import { jsonSchema, tool, type Tool } from "ai";

import { asObject, MAX_APPROVAL_FIELDS, UNEXPECTED_CHANGES } from "../agentKit/partialApproval";
import {
  confirmedChanges,
  partialApprovalSummary,
  UNCONFIRMED_CHANGES,
  type ApprovedProjection,
} from "../agentKit/partialApprovalOutcome";
import { ACCESS_ENDED_TOOL_RESULT } from "./accessGuard";
import { recordHttpsUrl } from "../appRecords/value";
import { AccessEndedError, isAccessDenial } from "../membership/accessGate";
import { checksSignIn } from "../connectedApps/signInCheck";
import { aiOffFromHere, httpFailure, isAiOff, McpAiOffError, saysAiOff, saysCutOff, throwIfAiOff } from "../connectedApps/aiOffAnswer";
import { isComposioMcpUrl } from "../connectors/composioApi";
import type { StepEnd } from "../validators";
import { blockIn } from "./appAnswers/blockAnswer";
import { createKeptAnswers } from "./appAnswers/keptAnswers";
import type { Outcome } from "./ownWords/heard";
import { NO_CONTENT, READ_APP_ANSWER_NAME } from "./appAnswers/notes";
import type { AppAnswer } from "./appAnswers/shape";
import { captureApprovedRead, type ApprovedReadReceipt } from "../agentKit/approvedReadReceipt";
import {
  isOpenedRecordRefusal,
  openedRecordMetadata,
  OPENED_RECORD_REFUSAL_CODE,
  OPENED_RECORD_REFUSAL_GUIDANCE,
  OPENED_RECORD_REFUSAL_REASON,
  type OpenedRecord,
} from "../connectedApps/openedRecord";
import {
  approvedCallFailure,
  batchOutcome,
  batchResults,
  isNotAccepted,
  isTurnedDown,
  type BatchResults,
  PARTLY_RAN_GUIDANCE,
} from "./callOutcome";
import { checkedSchema } from "./checkedSchema";
import { frameIntegrationData, frameIntegrationTools } from "./dataFrame";
import { mcpCallParams, type McpCallMetadata } from "./mcpCallParams";
import {
  createMcpFailureDiagnostic,
  diagnosticFromMcpPayload,
  diagnosticFromThrownError,
  explainExpiredSignIn,
  explainRefusal,
  formatMcpFailureDiagnostic,
  isAuthFailure,
  isRefusedSignIn,
  isExplained,
  isPlanUsedUp,
  isSignInExpired,
  McpFailureError,
  type McpFailureDiagnostic,
  unusableIntegration,
  withMcpIntegration,
  withMcpOperation,
} from "./mcpDiagnostics";
import type { SkippedMcpServer } from "./mcpResolve";
import {
  listingLines,
  MAX_MCP_TOOLS,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
  toolListing,
} from "./mcpToolListing";
import {
  assertSafeFetchUrl,
  readTextCapped,
  ResponseTooLargeError,
} from "./urlSafety";

export { MAX_MCP_TOOLS, MCP_CALL_TOOL_NAME, MCP_LIST_TOOLS_NAME };

// A tiny MCP-over-HTTP client built on `fetch`. We deliberately avoid
// `@modelcontextprotocol/sdk` (Node-only deps that won't load in Convex's HTTP
// action runtime) and the AI SDK's `experimental_createMCPClient` (its built-in
// transport is SSE-only). MCP's Streamable-HTTP transport is just JSON-RPC 2.0
// over POST, so `initialize`, `tools/list` and `tools/call` are a handful of
// fetch calls. Some servers answer a POST with `text/event-stream`, so we parse
// that shape too. Only remote HTTP servers are supported (Convex can't spawn the
// local `stdio` kind).

const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT_MS = 8_000;
/** A tool name as the MCP spec asks for it, plus the "/" and ":" some apps use. */
const TOOL_NAME = /^[\w./:-]{1,128}$/;
/** Most tools/list pages read for one listing (MCP pagination). */
const MAX_LIST_PAGES = 5;
/** The most of one answer the model reads at a time. The rest stays within
 *  its reach for the reply (appAnswers/keptAnswers.ts). */
const MAX_TOOL_RESULT_CHARS = 16_000;
/** The most of one MCP answer (JSON or SSE) we will buffer: initialize,
 *  tools/list and tools/call alike. A bigger answer is refused unread. */
export const MAX_MCP_BODY_BYTES = 4 * 1024 * 1024;

export type McpHeader = { key: string; value: string };

/** A server as the stream path knows it: label, endpoint, decrypted headers. */
export type McpServerConfig = {
  /** The Convex row id, echoed back via onServerError (position-independent). */
  id?: string;
  /** Hash of the row's connection config (url, auth, account), so an
   *  approval can be bound to exactly this server as configured. */
  revision?: string;
  /** Stable preset key (a connector toolkit), for code-level allowlists. */
  preset?: string;
  name: string;
  url: string;
  headers: McpHeader[];
};

export type McpToolDef = {
  name: string;
  /** The server's display name for the tool. For the approval card only. */
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /** True only when the server's own tools/list marks the tool
   *  `annotations.readOnlyHint === true`. Never taken from the model, and
   *  never trusted for approval or bindings (any server can claim it): those
   *  use the audited lists in agentKit/policy.ts. */
  readOnlyHint?: boolean;
};

/** One gateway call, after the server and tool were resolved from the
 *  server's own listing and the arguments parsed. */
export type McpCallRequest = {
  server: McpServerConfig;
  tool: McpToolDef;
  rawArguments: string | undefined;
  toolCallId?: string;
};

export type McpCallDecision =
  | {
      allow: true;
      projection?: ApprovedProjection;
      /** Told how the call went, once it has. */
      settle?: (result: McpCallOutcome) => Promise<void>;
      /** Re-checked after the handshake, right before the tools/call request
       *  leaves. A refusal sends nothing, and the call settles as not sent.
       *  Used for approved calls, so a chat that changed after the approval
       *  was consumed never sends it. */
      recheck?: () => Promise<RecheckResult>;
    }
  | { allow: false; message: string };

/** Why a call stopped at its last check: the chip text and the message the
 *  model reads. */
export type RecheckRefusal = { reason: string; message: string };
/** The last check's answer: go (null), refused, or the user lost access. */
export type RecheckResult = RecheckRefusal | null | { accessEnded: true };

/** Why a call has no normal outcome: it never went out, or it went out and
 *  nothing shows whether the app did it. */
export type McpDelivery = "not_sent" | "unknown";

/** How an approved call went. `reason` says why it didn't work, in words for
 *  the person (callOutcome.ts). */
export type McpCallOutcome = {
  ok: boolean;
  delivery?: McpDelivery;
  /** The app itself answered, with an error. */
  answeredError?: true;
  reason?: string;
  confirmedFields?: string[];
  approvedRead?: ApprovedReadReceipt;
};

/** Decides whether a resolved call may be sent. A refusal settles its own
 *  chat chip; the gateway just hands the message back to the model. */
export type McpCallAuthorizer = (
  call: McpCallRequest,
) => Promise<McpCallDecision>;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

function baseHeaders(headers: McpHeader[], sessionId?: string) {
  const out: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
  };
  for (const { key, value } of headers) {
    if (key.trim()) out[key.trim()] = value;
  }
  if (sessionId) out["Mcp-Session-Id"] = sessionId;
  return out;
}

/**
 * Pull the JSON-RPC message matching `id` out of a response, whether it came
 * back as a single JSON body or an SSE (`text/event-stream`) stream of events.
 */
async function readRpcMessage(
  response: Response,
  id: number,
): Promise<JsonRpcMessage | null> {
  const contentType = response.headers.get("content-type") ?? "";
  let body: string;
  try {
    body = await readTextCapped(response, MAX_MCP_BODY_BYTES);
  } catch (error) {
    if (!(error instanceof ResponseTooLargeError)) throw error;
    // A tools/call that gets here was already sent, so the caller reports
    // it as delivery unknown; a listing or handshake just fails.
    throw new McpFailureError(
      createMcpFailureDiagnostic({
        operation: id === 1 ? "initialize" : id === 3 ? "tools/call" : "tools/list",
        code: "RESPONSE_TOO_LARGE",
        reason: `The integration's answer was larger than ${MAX_MCP_BODY_BYTES / (1024 * 1024)} MiB, so it was not read.`,
        retrySafe: false,
        ...(id === 3
          ? {
              retryGuidance:
                "The request was sent, but its answer was too large to read, so we couldn't confirm the result. Do not run it again; ask the user to check the connected app before trying again.",
            }
          : {}),
        requestWasSent: true,
      }),
    );
  }
  if (!body) return null;

  if (contentType.includes("text/event-stream")) {
    for (const block of body.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      if (!data) continue;
      try {
        const msg = JSON.parse(data) as JsonRpcMessage;
        if (msg.id === id) return msg;
      } catch {
        // Ignore non-JSON SSE comments/keepalives.
      }
    }
    return null;
  }

  try {
    return JSON.parse(body) as JsonRpcMessage;
  } catch {
    return null;
  }
}

const MAX_REDIRECTS = 3;

/** A failure that is about the server's address, so trying again won't help.
 *  Nothing was done there. */
const addressFailure = (code: "BAD_ADDRESS" | "NOT_MCP", reason: string) =>
  new McpFailureError(
    createMcpFailureDiagnostic({
      operation: "connect",
      code,
      reason,
      retrySafe: false,
      requestWasSent: false,
    }),
  );

/** Asked right before each MCP request and redirect hop; false means the
 *  user lost access, nothing more is sent and AccessEndedError is thrown. */
export type McpBeforeRequest = () => Promise<boolean>;

/**
 * POST to a server without ever carrying its headers to another origin. Fetch
 * keeps custom headers like `x-api-key` across a 307, so redirects are taken
 * by hand: same-origin ones (a trailing slash, a moved path) are followed, a
 * hop anywhere else fails. Secrets and the URL safety check both stay on the
 * origin the user saved.
 */
async function mcpFetch(
  url: string,
  init: RequestInit,
  beforeRequest?: McpBeforeRequest,
  /** Called as each hop is handed to fetch: from then on it may have arrived. */
  onDispatch?: () => void,
  /** The approval recheck: the last await before each hop is handed to
   *  fetch, after the access check, so nothing can change in between
   *  except within this one read. */
  beforeSend?: () => Promise<RecheckResult>,
  /** False hands a 3xx back to the caller instead of following it. A
   *  tools/call POST is never replayed to a new URL: the first one may
   *  already have acted. Handshake and listing still follow redirects. */
  followRedirects = true,
): Promise<Response> {
  let current = new URL(url);
  for (let hop = 0; ; hop += 1) {
    if (beforeRequest && !(await beforeRequest())) throw new AccessEndedError();
    if (beforeSend) {
      const verdict = await beforeSend();
      if (verdict && "accessEnded" in verdict) throw new AccessEndedError();
      if (verdict) throw new McpCallRefusedError(verdict);
    }
    // An aborted signal means this hop never leaves, so it isn't dispatched.
    init.signal?.throwIfAborted();
    onDispatch?.();
    const res = await fetch(current, { ...init, redirect: "manual" });
    const location =
      res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location || !followRedirects) return res;
    const next = new URL(location, current);
    if (next.origin !== current.origin) {
      throw addressFailure(
        "BAD_ADDRESS",
        `The server's address leads to a different site, ${next.host}, so FES AI stopped there. Check the server URL.`,
      );
    }
    if (hop >= MAX_REDIRECTS) {
      throw addressFailure(
        "BAD_ADDRESS",
        "The server's address keeps redirecting. Check the server URL.",
      );
    }
    current = next;
  }
}

/** Open a session: `initialize` then the `notifications/initialized` ack. */
async function handshake(
  url: string,
  headers: McpHeader[],
  signal: AbortSignal,
  beforeRequest?: McpBeforeRequest,
  protectCall?: "openedRecord" | "fieldApproval",
): Promise<string | undefined> {
  // Both list + call routes start here, so this one guard covers every JSON-RPC
  // fetch against a server URL (https + non-internal host).
  try {
    assertSafeFetchUrl(url);
  } catch (error) {
    throw addressFailure(
      "BAD_ADDRESS",
      error instanceof Error ? error.message : "That URL can't be used.",
    );
  }
  const initRes = await mcpFetch(url, {
    method: "POST",
    headers: baseHeaders(headers),
    signal,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "whirl", version: "1.0.0" },
      },
    }),
  }, beforeRequest);
  if (!initRes.ok) {
    throw new McpFailureError(
      await httpFailure(url, "initialize", initRes),
    );
  }
  const sessionId = initRes.headers.get("mcp-session-id") ?? undefined;
  const msg = await readRpcMessage(initRes, 1);
  if (msg?.error) {
    throwIfAiOff(url, "initialize", msg.error);
    throw new McpFailureError(
      diagnosticFromMcpPayload(
        "initialize",
        msg.error,
        msg.error.message ?? "The integration rejected initialization.",
      ),
    );
  }
  if (protectCall && (
    msg?.id !== 1 || msg.jsonrpc !== "2.0" ||
    (msg.result as { protocolVersion?: string } | undefined)?.protocolVersion !== PROTOCOL_VERSION
  )) {
    const requirement = protectCall === "openedRecord"
      ? "to keep the request on the record you opened"
      : "for field approvals";
    const reason = `This app did not agree to MCP ${PROTOCOL_VERSION}, which is required ${requirement}.`;
    throw new McpCallRefusedError({ reason, message: `Nothing was sent. ${reason}` });
  }

  // Best-effort ack; some servers require it, none should fail the turn on it.
  try {
    await mcpFetch(url, {
      method: "POST",
      headers: baseHeaders(headers, sessionId),
      signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    }, beforeRequest);
  } catch (error) {
    if (error instanceof AccessEndedError) throw error;
    // Ignore — the next request will surface any real connection problem.
  }

  return sessionId;
}

/**
 * The signal every request of one list or call carries: aborted by the
 * per-request timeout, or by `outer` (the chat turn's abort signal, fired on
 * a stop or when access ends), whichever comes first. fetch rejects a request
 * in flight the moment its signal aborts, so a stopped turn stops waiting on
 * the integration. Whether the server already acted is not knowable then.
 * `done` aborts it too, so nothing is downloaded any more once the list or
 * call is over. Only once: in Convex a second abort() on the same controller
 * ends the whole action.
 */
function withTimeout(outer?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const end = () => {
    if (!controller.signal.aborted) controller.abort(outer?.reason);
  };
  const timer = setTimeout(end, REQUEST_TIMEOUT_MS);
  if (outer?.aborted) end();
  else outer?.addEventListener("abort", end, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", end);
      end();
    },
  };
}

/** A tools/call that left and has no answer: a transport error or deadline
 *  after dispatch, an HTTP 5xx reply, or a reply with no JSON-RPC response in
 *  it. The server may have acted, so an approved call records outcome
 *  "unknown". */
/** What the model reads when a tools/call request left but its result
 *  can't be confirmed (for example, refused on a redirect hop). */
export function sentUnconfirmedMessage(integration: string, tool: string): string {
  return `"${tool}" on ${integration} was sent, but its result couldn't be confirmed, so it may or may not have happened. Do not run it again. Tell the user to check the connected app before trying again.`;
}

/** The call's last check (McpCallDecision.recheck) refused a tools/call
 *  hop before it was handed to fetch, or the server can't be used anymore
 *  (connectors/stillConnected.ts), which stops any request to it. Nothing was
 *  sent unless an earlier hop (before a redirect) already left; the gateway
 *  tells them apart. */
export class McpCallRefusedError extends Error {
  constructor(readonly refusal: RecheckRefusal) {
    super(refusal.reason);
    this.name = "McpCallRefusedError";
  }
}

export class McpDeliveryUnknownError extends McpFailureError {
  constructor(diagnostic: McpFailureDiagnostic) {
    super(diagnostic);
    this.name = "McpDeliveryUnknownError";
  }
}

/** The server got the tools/call request and answered with an error. */
export class McpCallAnsweredError extends McpFailureError {
  constructor(
    diagnostic: McpFailureDiagnostic,
    /** It cut the call off, and says it can't tell whether it ran. */
    readonly cutOff = false,
  ) {
    super(diagnostic);
    this.name = "McpCallAnsweredError";
  }
}

/** The server turned the whole tools/call request down, so it ran nothing. */
export class McpCallTurnedDownError extends McpCallAnsweredError {
  constructor(diagnostic: McpFailureDiagnostic) {
    super(diagnostic);
    this.name = "McpCallTurnedDownError";
  }
}

/** A tools/call answered with a redirect, which is never followed for the
 *  call: it was sent, and what the server did is unknown. Not a server
 *  fault, so the gateway records no connection error for it. */
export class McpRedirectNotFollowedError extends McpDeliveryUnknownError {
  constructor(diagnostic: McpFailureDiagnostic) {
    super(diagnostic);
    this.name = "McpRedirectNotFollowedError";
  }
}

/** The error a list or call throws when its caller's signal aborted it. */
export class McpAbortedError extends Error {
  constructor() {
    super("The integration request was cancelled.");
    this.name = "McpAbortedError";
  }
}

/** JSON-RPC's code for a method the server doesn't have. */
const METHOD_NOT_FOUND = -32601;

/** Connect to a server and list the tools it advertises. */
export async function mcpListTools(
  url: string,
  headers: McpHeader[],
  {
    beforeRequest,
    signal: outer,
  }: {
    beforeRequest?: McpBeforeRequest;
    /** Cancels the listing, including a request already in flight. */
    signal?: AbortSignal;
  } = {},
): Promise<McpToolDef[]> {
  const { signal, done } = withTimeout(outer);
  try {
    const sessionId = await handshake(url, headers, signal, beforeRequest);
    // tools/list is paginated (nextCursor). Pages are read on the one
    // session, up to MAX_LIST_PAGES; a server with more stops there.
    const tools: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const id = 2 + page * 1_000;
      const res = await mcpFetch(url, {
        method: "POST",
        headers: baseHeaders(headers, sessionId),
        signal,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/list",
          ...(cursor ? { params: { cursor } } : {}),
        }),
      }, beforeRequest);
      if (!res.ok) {
        throw new McpFailureError(
          await httpFailure(url, "tools/list", res),
        );
      }
      const msg = await readRpcMessage(res, id);
      // A server without tools may not know the method at all.
      if (msg?.error?.code === METHOD_NOT_FOUND) break;
      if (msg?.error) {
        throwIfAiOff(url, "tools/list", msg.error);
        throw new McpFailureError(
          diagnosticFromMcpPayload(
            "tools/list",
            msg.error,
            msg.error.message ?? "The integration rejected tools/list.",
          ),
        );
      }
      const result = msg?.result as
        | { tools?: unknown[]; nextCursor?: unknown }
        | undefined;
      if (Array.isArray(result?.tools)) {
        tools.push(...result.tools);
      } else if (page === 0) {
        // Any web page can answer the requests above. Only an MCP server
        // answers this one with a list.
        throw addressFailure(
          "NOT_MCP",
          "The server's address answered, but not with a list of MCP tools.",
        );
      }
      cursor =
        typeof result?.nextCursor === "string" && result.nextCursor
          ? result.nextCursor
          : undefined;
      if (!cursor) break;
    }
    const defs: McpToolDef[] = [];
    for (const raw of tools) {
      const t = raw as {
        name?: unknown;
        title?: unknown;
        description?: unknown;
        inputSchema?: unknown;
        annotations?: unknown;
      };
      if (typeof t.name !== "string" || !t.name) continue;
      // Older servers put the title with the annotations.
      const title = t.title ?? (t.annotations as { title?: unknown } | null | undefined)?.title;
      defs.push({
        name: t.name,
        ...(typeof title === "string" ? { title } : {}),
        description:
          typeof t.description === "string" ? t.description : undefined,
        inputSchema:
          t.inputSchema && typeof t.inputSchema === "object"
            ? (t.inputSchema as Record<string, unknown>)
            : undefined,
        ...(t.annotations &&
        typeof t.annotations === "object" &&
        (t.annotations as { readOnlyHint?: unknown }).readOnlyHint === true
          ? { readOnlyHint: true }
          : {}),
      });
    }
    return defs;
  } catch (error) {
    if (error instanceof AccessEndedError) throw error;
    if (error instanceof McpCallRefusedError) throw error;
    if (outer?.aborted) throw new McpAbortedError();
    throw new McpFailureError(
      withMcpOperation(
        diagnosticFromThrownError("tools/list", error),
        "tools/list",
      ),
    );
  } finally {
    done();
  }
}

/** Flatten an MCP `tools/call` result's content blocks into plain text. */
function flattenContent(result: unknown): string {
  const content = (result as { content?: unknown } | undefined)?.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      const b = block as { type?: string; text?: string };
      if (b?.type === "text" && typeof b.text === "string") {
        parts.push(b.text);
      } else if (b?.type) {
        parts.push(`[${b.type} content omitted]`);
      }
    }
    if (parts.length) return parts.join("\n");
  }
  const structured = (result as { structuredContent?: unknown } | undefined)
    ?.structuredContent;
  if (structured !== undefined) {
    try {
      return JSON.stringify(structured);
    } catch {
      // fall through
    }
  }
  return "";
}

/** Everything in a result that can be read, uncut. Some apps write a sentence in
 *  the text and put the list itself in `structuredContent`. */
function wholeAnswer(url: string, tool: string, result: unknown): AppAnswer {
  const { content, structuredContent } = (result ?? {}) as { content?: unknown; structuredContent?: unknown };
  const blocks = (Array.isArray(content) ? content : []) as ({ type?: string; text?: unknown } | null)[];
  const texts = blocks.flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []));
  if (structuredContent && !texts.some((text) => /^\s*[[{]/.test(text))) texts.push(JSON.stringify(structuredContent));
  const block = blockIn(url, tool, texts);
  return { texts, ...(block ? { block } : {}), unreadable: blocks.filter((block) => block?.type && block.type !== "text").length };
}

/** Composio's answer to a call the app refused: `successful: false` at the top.
 *  Further in it is about one item of an answer that worked. */
function saysUnsuccessful(text: string): boolean {
  if (!text.trimStart().startsWith("{")) return false;
  try {
    return (JSON.parse(text) as { successful?: unknown }).successful === false;
  } catch {
    return false;
  }
}

export type McpCallResult = {
  text: string;
  isError: boolean;
  /** A batch in which some actions didn't work. `text` says which. */
  partly?: BatchResults;
  /** The answer was longer than the caller's cap and has been clipped. */
  truncated: boolean;
  /** All of it, unless the call failed. */
  answer?: AppAnswer;
  correlated?: true;
  failure?: McpFailureDiagnostic;
  /** The app says that AI is turned off in it, after some of a batch worked. */
  aiOff: boolean;
  /** The app cut the call off, and says it can't tell whether it ran. */
  cutOff?: true;
  openedRecordRefused?: true;
  structuredContent?: unknown;
  unrequestedFields?: true;
};

function refusedUnrequestedFields(result: unknown): boolean {
  const body = asObject(result);
  const first = Array.isArray(body?.content) ? asObject(body.content[0]) : undefined;
  if (body?.isError !== true || first?.type !== "text" || typeof first.text !== "string" || first.text.length > 65_536) {
    return false;
  }
  try {
    const fault = asObject(JSON.parse(first.text));
    return fault?.ok === false && fault.kind === "fields_not_requested" && typeof fault.message === "string" &&
      Array.isArray(fault.fields) && fault.fields.length > 0 && fault.fields.length <= MAX_APPROVAL_FIELDS &&
      fault.fields.every((field) => typeof field === "string" && field.length > 0 && field.length <= 200);
  } catch {
    return false;
  }
}

/**
 * Connect to a server and invoke one tool by its real (un-namespaced) name.
 *
 * `maxChars` defaults to the model's budget, because the model is the usual
 * caller and a tool result it reads is prompt context. A data binding renders
 * into a component instead of a prompt, so it passes its own, much larger cap
 * — clipping a JSON body at 16k doesn't shorten it, it breaks it.
 */
export async function mcpCallTool(
  url: string,
  headers: McpHeader[],
  toolName: string,
  args: unknown,
  {
    maxChars = MAX_TOOL_RESULT_CHARS,
    beforeRequest,
    beforeCall,
    onCallSent,
    openedRecordMetadata: recordMeta,
    partialApproval,
    signal: outer,
  }: {
    maxChars?: number;
    beforeRequest?: McpBeforeRequest;
    /** The last await before tools/call (and any redirect hop of it) is
     *  handed to fetch, after the access check. A refusal throws
     *  McpCallRefusedError and sends nothing. */
    beforeCall?: () => Promise<RecheckResult>;
    /** Cancels the call, including a tools/call request already in flight. */
    signal?: AbortSignal;
    /** Called when the tools/call request itself (not the handshake) is
     *  handed to fetch, so the server may act on it from then on. */
    onCallSent?: () => void;
    openedRecordMetadata?: McpCallMetadata;
    partialApproval?: { metadata?: McpCallMetadata };
  } = {},
): Promise<McpCallResult> {
  const fromComposio = isComposioMcpUrl(url);
  const { signal, done } = withTimeout(outer);
  // Set once tools/call is handed to fetch. From then until the server's
  // answer is read, a failure leaves the outcome unknown.
  let dispatched = false;
  let answered = false;
  try {
    const params = mcpCallParams(toolName, args, recordMeta, partialApproval?.metadata);
    if (!params) {
      const reason = "This app has conflicting metadata settings. Ask your app administrator to check them.";
      throw new McpCallRefusedError({ reason, message: `Nothing was sent. ${reason}` });
    }
    const protection = recordMeta ? "openedRecord" : partialApproval ? "fieldApproval" : undefined;
    const sessionId = await handshake(url, headers, signal, beforeRequest, protection);
    const res = await mcpFetch(url, {
      method: "POST",
      headers: baseHeaders(headers, sessionId),
      signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params,
      }),
    }, beforeRequest, () => {
      dispatched = true;
      onCallSent?.();
    }, beforeCall, false);
    if (res.status >= 300 && res.status < 400) {
      // Never re-POSTed (mcpFetch above): the request already left and the
      // server may have acted before redirecting, so the outcome is unknown.
      throw new McpRedirectNotFollowedError(
        createMcpFailureDiagnostic({
          operation: toolName,
          status: res.status,
          reason: `The integration answered ${toolName} with a redirect, which isn't followed for actions, so its result couldn't be confirmed.`,
          retrySafe: false,
          retryGuidance:
            "The request was sent, but we couldn't confirm the result. Do not run it again; ask the user to check the connected app before trying again.",
          requestWasSent: true,
        }),
      );
    }
    if (!res.ok) {
      const diagnostic = await httpFailure(url, toolName, res);
      // A 5xx (a gateway's 502/503/504 included) can come from a proxy after
      // the server already ran the call, so it proves nothing about the
      // outcome. Only a 4xx is the server's own answer.
      if (res.status >= 500) throw new McpDeliveryUnknownError(diagnostic);
      answered = true;
      const Failure = isTurnedDown(res.status) ? McpCallTurnedDownError : McpCallAnsweredError;
      throw new Failure(explainRefusal(diagnostic, { fromComposio }));
    }
    const msg = await readRpcMessage(res, 3);
    if (!msg || (msg.result === undefined && !msg.error) ||
      ((recordMeta || partialApproval) && (msg.id !== 3 || msg.jsonrpc !== "2.0"))) {
      throw new Error(`${toolName} returned no JSON-RPC response.`);
    }
    answered = true;
    if (msg?.error) {
      const cutOff = saysCutOff(msg.error.data);
      if (!cutOff) throwIfAiOff(url, toolName, msg.error);
      const Failure = isNotAccepted(msg.error.code) && !cutOff ? McpCallTurnedDownError : McpCallAnsweredError;
      throw new Failure(
        explainExpiredSignIn(
          explainRefusal(
            diagnosticFromMcpPayload(
              toolName,
              msg.error,
              msg.error.message ?? `The integration rejected ${toolName}.`,
            ),
            { fromComposio, answer: JSON.stringify(msg.error) },
          ),
        ),
        cutOff,
      );
    }
    const result = msg?.result;
    if (recordMeta && isOpenedRecordRefusal(result)) {
      return {
        text: OPENED_RECORD_REFUSAL_REASON,
        isError: true,
        truncated: false,
        aiOff: false,
        openedRecordRefused: true,
        failure: createMcpFailureDiagnostic({
          operation: toolName,
          code: OPENED_RECORD_REFUSAL_CODE,
          reason: OPENED_RECORD_REFUSAL_REASON,
          requestWasSent: true,
          retrySafe: false,
          retryGuidance: OPENED_RECORD_REFUSAL_GUIDANCE,
        }),
      };
    }
    const raw = flattenContent(result);
    const text = raw.slice(0, maxChars);
    const truncated = raw.length > maxChars;
    const batch = batchResults(toolName, raw);
    const partly = batch && batch.failed > 0 && batch.worked + batch.failed > 1 ? batch : undefined;
    // Composio can answer a refused call with `successful: false` and no
    // isError.
    const refused =
      Boolean((result as { isError?: boolean })?.isError) || saysUnsuccessful(raw) || Boolean(batch?.failed);
    const said = [raw, (result as { structuredContent?: unknown } | null | undefined)?.structuredContent];
    const cutOff = refused && !partly && saysCutOff(...said);
    const aiOff = refused && !cutOff && saysAiOff(url, said);
    // Actions in a batch that worked were done all the same.
    if (aiOff && !batch?.worked) throw new McpAiOffError(toolName);
    const failure = refused && !partly
      ? explainExpiredSignIn(
          explainRefusal(diagnosticFromMcpPayload(toolName, result, text), { fromComposio, answer: raw }),
        )
      : undefined;
    if (failure) {
      return {
        text: formatMcpFailureDiagnostic(failure),
        isError: true,
        truncated: false,
        failure,
        aiOff,
        ...(cutOff ? { cutOff } : {}),
        ...(partialApproval && refusedUnrequestedFields(result) ? { unrequestedFields: true } : {}),
      };
    }
    return {
      text: text || NO_CONTENT,
      isError: false,
      ...(partly ? { partly } : {}),
      ...(partialApproval ? { structuredContent: (result as { structuredContent?: unknown } | null)?.structuredContent } : {}),
      truncated,
      answer: wholeAnswer(url, toolName, result),
      ...(msg.id === 3 && msg.jsonrpc === "2.0" ? { correlated: true } : {}),
      aiOff,
    };
  } catch (error) {
    if (error instanceof AccessEndedError) throw error;
    if (error instanceof McpCallRefusedError) throw error;
    if (outer?.aborted) throw new McpAbortedError();
    if (error instanceof McpDeliveryUnknownError || error instanceof McpAiOffError) throw error;
    if (error instanceof McpFailureError && answered) throw error;
    const diagnostic = withMcpOperation(
      diagnosticFromThrownError(toolName, error),
      toolName,
    );
    throw dispatched && !answered
      ? new McpDeliveryUnknownError(diagnostic)
      : new McpFailureError(diagnostic);
  } finally {
    done();
  }
}

/** Slugify a server name so lookups tolerate spacing/casing differences. */
function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "server"
  );
}

/** What the model reads when its integration request was cancelled. */
export const MCP_CANCELLED_TOOL_RESULT =
  "Cancelled: this reply was stopped while the integration request was in flight. If the request had already been sent, the integration may have acted on it; check before trying again.";

/** A failed request as the model reads it: what the app said inside the frame,
 *  then what to do next, which is our own advice. */
function failureForModel(
  integration: string,
  { retry: { guidance, ...retry }, ...error }: McpFailureDiagnostic,
): string {
  const details = JSON.stringify({ ok: false, error: { ...error, retry } });
  return `${frameIntegrationData(integration, details)}\n${guidance}`;
}

/** A tool list that couldn't be read, as the answer to a call that needed it.
 *  Our advice for a failed request says it may have done something, and this
 *  call was never sent. */
function callNotSent(failure: McpFailureDiagnostic): McpFailureDiagnostic {
  return createMcpFailureDiagnostic({
    ...failure,
    retrySafe: !isAuthFailure(failure),
    retryGuidance: isSignInExpired(failure)
      ? `${failure.retry.guidance} The call was never made; no provider action was sent.`
      : isAuthFailure(failure)
      ? "Reconnect the integration or fix its permissions before retrying; no provider action was sent."
      : "Retry once the integration is reachable; no provider action was sent.",
    retryAfterSeconds: failure.retry.afterSeconds,
  });
}

/** Whether a tool name belongs to the MCP gateway (both tools share the prefix). */
export function isMcpToolName(name: string): boolean {
  return name.startsWith("mcp_");
}

/**
 * The model's gateway to the user's integrations. Instead of preloading every
 * server's full toolset into the request (40 tools' worth of schemas bloating
 * context whether or not any get used), the model is given just two tools:
 * `mcp_list_tools` to discover what an integration offers, and `mcp_call_tool`
 * to run one. The system prompt carries only each integration's name +
 * description, and `resolveServers` is invoked lazily on first use — so a turn
 * that never touches an integration pays zero MCP round trips.
 *
 * Because the gateway schemas are hand-written primitives, none of the strict
 * provider (Gemini) schema surgery the old per-tool injection needed applies:
 * real tool schemas only ever appear as *text* inside a listing result.
 */
export function createMcpGatewayTools({
  resolveServers,
  skippedServers = [],
  onToolsListed,
  onToolsListResult,
  onToolResult,
  onServerResult,
  onModelRead,
  authorize,
  openedRecord,
  beforeDispatch,
  signal,
}: {
  /**
   * Resolves the user's enabled servers (decrypting headers / refreshing OAuth)
   * the first time the model reaches for an integration. Callers should
   * memoize; both gateway tools await it on every call.
   */
  resolveServers: () => Promise<McpServerConfig[]>;
  /** The servers `resolveServers` leaves out, filled in as it runs. */
  skippedServers?: readonly SkippedMcpServer[];
  onToolsListed: (info: {
    server: string;
    toolCount: number;
  }) => Promise<void>;
  onToolsListResult: (info: {
    server: string;
    ok: boolean;
    error?: string;
    /** The person has to sign in to this server again. */
    reconnectServerId?: string;
  }) => Promise<void>;
  onToolResult: (info: {
    server: string;
    tool: string;
    ok: boolean;
    error?: string;
    /** The app answered with an error. */
    answeredError?: boolean;
    /** Otherwise, what the approval card says as well. */
    ended?: StepEnd;
    reconnectServerId?: string;
  }) => Promise<void>;
  /** Persist a connection outcome for the settings UI ("Connected" / lastError). */
  onServerResult?: (info: {
    id?: string;
    /** The server's settings in this turn, which may have been edited since. */
    revision?: string;
    ok: boolean;
    error?: string;
    /** The server rejected our credential — the row needs a reconnect. */
    authExpired?: boolean;
    /** A tool ran, so the sign-in works. A list of tools doesn't show that
     *  for an app through Composio, which answers it with FES AI's own key. */
    toolRan?: boolean;
  }) => Promise<void>;
  /** What a tool hands back to the model, and what became of the call, so that
   *  none of our own words in it reach the person (ownWords/guard.ts). */
  onModelRead?: (text: string, about: { app: string; outcome: Outcome }) => void;
  /** The agent approval gate (agentKit/policy.ts). Runs after the tool is
   *  confirmed in the server's own listing and before anything is sent. */
  authorize?: McpCallAuthorizer;
  openedRecord?: OpenedRecord;
  /** The user's access, and whether they still have this server, re-read
   *  right before each request leaves for it (tools/list, tools/call, the
   *  @mention preload). False sends nothing and touches no server row. A
   *  server that was disconnected throws McpCallRefusedError. Asked without a
   *  server, it is about the user's access alone. */
  beforeDispatch?: (server?: McpServerConfig) => Promise<boolean>;
  /** The turn's abort signal (a stop, or access ending). Cancels every
   *  request this gateway has in flight, tools/call included. */
  signal?: AbortSignal;
}): {
  tools: Record<string, Tool>;
  preloadTools: (
    integration: string,
  ) => Promise<{ server: string; toolLines: string[] } | null>;
  /** Whether this server turns the person's sign-in down. Any other failure is
   *  a no. */
  refusesSignIn: (serverId: string) => Promise<boolean>;
  /** What to add to a finished reply when an app's list was only part of it, or
   *  nothing. */
  partialListLine: (reply: string) => string;
} {
  const keyOf = (server: McpServerConfig) => server.id ?? server.name;
  /** The servers that said in this turn that AI is turned off in their app.
   *  Nothing more is sent to them. It isn't saved, so the next turn asks again. */
  const aiOff = new Set<string>();
  /** What became of each call, by the input the model gave it. */
  const became = new WeakMap<object, { app: string; outcome: Outcome }>();
  const reported = (from: Tool): Tool => ({
    ...from,
    execute: async (input, options) => {
      const text = await from.execute!(input, options);
      onModelRead?.(String(text), became.get(input) ?? { app: String(input.integration ?? ""), outcome: "nothing ran" });
      return text;
    },
  });
  /** The app whose kept answer couldn't be read any more. */
  let closedApp: string | undefined;
  /** The same for reading a kept answer, which calls no app. */
  const reportedRead = (from: Tool): Tool => ({
    ...from,
    execute: async (input, options) => {
      closedApp = undefined;
      const text = await from.execute!(input, options);
      onModelRead?.(String(text), { app: closedApp ?? "", outcome: closedApp === undefined ? "worked" : "nothing ran" });
      return text;
    },
  });
  const nowAiOff = (server: McpServerConfig, operation: string) => {
    aiOff.add(keyOf(server));
    return new McpAiOffError(operation, server.name);
  };
  const dispatchTo = (server?: McpServerConfig) => async () => {
    if (server && aiOff.has(keyOf(server))) throw nowAiOff(server, "tools/list");
    return beforeDispatch ? await beforeDispatch(server) : true;
  };
  const accessAllowed = dispatchTo();
  let refusedOpenedRecord = false;

  // The servers this turn already saved as working.
  const working = new Set<string>();

  /** A failure that a new sign-in fixes, in plain words. Composio itself turns
   *  FES AI's key down with the same 401, which no person can fix. */
  const explained = (server: McpServerConfig, failure: McpFailureDiagnostic) =>
    isComposioMcpUrl(server.url) ? failure : explainExpiredSignIn(failure);

  /** Offers the Reconnect button with a failure that a new sign-in fixes. */
  const reconnecting = (failure: McpFailureDiagnostic, id: string | undefined) =>
    id && isSignInExpired(failure) ? { reconnectServerId: id } : {};

  /** Saves that a server works, or why it doesn't. */
  const saveServerResult = async (
    server: McpServerConfig,
    { failure, toolRan = false }: { failure?: McpFailureDiagnostic; toolRan?: boolean } = {},
  ) => {
    // An app through Composio can list its tools and still turn a call down.
    const listed = keyOf(server);
    const ran = isComposioMcpUrl(server.url) ? `${listed}:ran` : listed;
    const key = toolRan ? ran : listed;
    if (failure) [listed, ran].forEach((saved) => working.delete(saved));
    else if (working.has(key)) return;
    else working.add(key);
    await onServerResult?.({
      id: server.id,
      revision: server.revision,
      ok: !failure,
      ...(failure
        ? {
            error: formatMcpFailureDiagnostic(failure),
            authExpired: isComposioMcpUrl(server.url)
              ? isSignInExpired(failure)
              : checksSignIn(server.url)
                ? isRefusedSignIn(failure)
                : isAuthFailure(failure),
          }
        : { toolRan }),
    });
  };

  // One tools/list per server per turn: list → call → list again reuses it.
  // Failed listings are evicted so a retry actually retries.
  const listings = new Map<string, Promise<McpToolDef[]>>();

  const listServerTools = (server: McpServerConfig) => {
    const key = keyOf(server);
    const existing = listings.get(key);
    if (existing) return existing;
    const listing = mcpListTools(server.url, server.headers, {
      beforeRequest: dispatchTo(server),
      ...(signal ? { signal } : {}),
    }).catch(async (error: unknown) => {
      listings.delete(key);
      // Access that ended, a server that was disconnected and a stopped turn
      // aren't the server's fault.
      if (
        isAccessDenial(error) ||
        error instanceof McpCallRefusedError ||
        error instanceof McpAbortedError
      ) {
        throw error;
      }
      const failure = withMcpIntegration(
        diagnosticFromThrownError("tools/list", error),
        server.name,
      );
      if (isAiOff(failure)) throw nowAiOff(server, "tools/list");
      await saveServerResult(server, { failure });
      throw new McpFailureError(failure);
    });
    listings.set(key, listing);
    return listing;
  };

  const findServer = <T extends { name: string }>(servers: readonly T[], name: string) => {
    const wanted = name.trim().toLowerCase();
    return (
      servers.find((s) => s.name.trim().toLowerCase() === wanted) ??
      servers.find((s) => slugify(s.name) === slugify(name))
    );
  };

  /** What the model reads about an integration that isn't among `servers`. */
  const whyUnusable = (operation: string, integration: string, servers: McpServerConfig[]) => {
    const skipped = findServer(skippedServers, integration);
    if (skipped && "aiOff" in skipped) return new McpAiOffError(operation, skipped.name).diagnostic;
    return unusableIntegration({
      operation,
      integration,
      connected: [...servers, ...skippedServers.filter((server) => !("gone" in server))].map(
        (server) => server.name,
      ),
      skipped,
    });
  };

  const keptAnswers = createKeptAnswers<McpServerConfig>({
    maxChars: MAX_TOOL_RESULT_CHARS,
    whyNot: async (server) => {
      try {
        return (await dispatchTo(server)()) ? null : ACCESS_ENDED_TOOL_RESULT;
      } catch (error) {
        if (isAccessDenial(error)) return ACCESS_ENDED_TOOL_RESULT;
        closedApp = server.name;
        if (error instanceof McpCallRefusedError) return error.refusal.message;
        if (error instanceof McpAiOffError) return failureForModel(server.name, error.diagnostic);
        throw error;
      }
    },
  });

  const listTool = tool({
    description:
      "List a connected integration's tools and input schemas before calling one.",
    inputSchema: jsonSchema<{
      integration: string;
      tools?: string[];
      search?: string;
    }>({
      type: "object",
      properties: {
        integration: {
          type: "string",
          description: "Exact listed integration name.",
        },
        tools: {
          type: "array",
          items: { type: "string" },
          description:
            "Only these tools, by exact name. Omit to list everything.",
        },
        search: {
          type: "string",
          description:
            'Finds tools, not what is in the app. Words for what the tool should do, such as "create invoice". Returns the closest tools with their inputs. Use it when the list is too long to show every tool.',
        },
      },
      required: ["integration"],
    }),
    execute: async (input) => {
      const { integration, tools, search } = input;
      let servers: McpServerConfig[];
      try {
        servers = await resolveServers();
      } catch (resolveError) {
        // An OAuth refresh refused by the access gate, or stopped with the
        // turn: neither is an integration fault.
        if (isAccessDenial(resolveError)) return ACCESS_ENDED_TOOL_RESULT;
        if (signal?.aborted) return MCP_CANCELLED_TOOL_RESULT;
        const error = formatMcpFailureDiagnostic(
          withMcpIntegration(
            createMcpFailureDiagnostic({
              operation: "tools/list",
              code: "INTEGRATION_RESOLUTION_FAILED",
              reason:
                "The user's integrations could not be reached right now.",
              retryGuidance:
                "Reconnect the integration, then retry; no provider action was sent.",
              requestWasSent: false,
            }),
            integration,
          ),
        );
        await onToolsListResult({
          server: integration,
          ok: false,
          error,
        });
        return error;
      }
      const server = findServer(servers, integration);
      if (!server) {
        const unusable = whyUnusable("tools/list", integration, servers);
        const skipped = findServer(skippedServers, integration);
        const name = skipped?.name ?? integration;
        const error = formatMcpFailureDiagnostic(withMcpIntegration(unusable, name));
        await onToolsListResult({
          server: name,
          ok: false,
          error,
          ...reconnecting(unusable, skipped?.id),
        });
        return error;
      }
      try {
        if (!(await dispatchTo(server)())) return ACCESS_ENDED_TOOL_RESULT;
        const defs = await listServerTools(server);
        await saveServerResult(server);
        await onToolsListed({ server: server.name, toolCount: defs.length });
        await onToolsListResult({ server: server.name, ok: true });
        became.set(input, { app: server.name, outcome: "worked" });
        if (defs.length === 0) {
          return `${server.name} advertises no tools right now.`;
        }
        return frameIntegrationTools(
          server.name,
          toolListing(server.name, defs, { tools, search }),
        );
      } catch (error) {
        // Access ended mid-handshake: not a server fault, so no error row.
        if (isAccessDenial(error)) return ACCESS_ENDED_TOOL_RESULT;
        // The turn was stopped: not a server fault either.
        if (error instanceof McpAbortedError) return MCP_CANCELLED_TOOL_RESULT;
        if (error instanceof McpCallRefusedError) {
          await onToolsListResult({ server: server.name, ok: false, error: error.refusal.reason });
          return error.refusal.message;
        }
        const diagnostic = explained(
          server,
          withMcpIntegration(diagnosticFromThrownError("tools/list", error), server.name),
        );
        await onToolsListResult({
          server: server.name,
          ok: false,
          error: formatMcpFailureDiagnostic(diagnostic),
          ...reconnecting(diagnostic, server.id),
        });
        if (isAiOff(diagnostic)) return failureForModel(server.name, diagnostic);
        return `Couldn't reach ${server.name}:\n${failureForModel(server.name, diagnostic)}`;
      }
    },
  });

  const callTool = tool({
    description: "Run a listed tool from a connected integration.",
    inputSchema: checkedSchema<{
      integration: string;
      tool: string;
      arguments?: string;
    }>({
      type: "object",
      properties: {
        integration: {
          type: "string",
          description: "Exact listed integration name.",
        },
        tool: {
          type: "string",
          description: "Listed tool name.",
        },
        arguments: {
          type: "string",
          description: "JSON object matching the listed schema. Omit if empty.",
        },
      },
      required: ["integration", "tool"],
    }),
    execute: async (input, options) => {
      // Anything but a plain name counts as a tool the app doesn't have.
      const toolName = TOOL_NAME.test(input.tool) ? input.tool : "";
      // Every exit path reports a result so the chat's pending "Using a tool"
      // chip always settles into a finalized state instead of dangling.
      const fail = async (
        server: string,
        diagnostic: McpFailureDiagnostic,
        serverId?: string,
        how: { answeredError?: boolean; ended?: StepEnd } = {},
      ) => {
        const enriched = withMcpIntegration(diagnostic, server);
        const error = formatMcpFailureDiagnostic(enriched);
        await onToolResult({
          server,
          tool: toolName,
          ok: false,
          error,
          ...how,
          ...reconnecting(diagnostic, serverId),
        });
        return error;
      };
      let servers: McpServerConfig[];
      try {
        servers = await resolveServers();
      } catch (resolveError) {
        if (isAccessDenial(resolveError)) return ACCESS_ENDED_TOOL_RESULT;
        if (signal?.aborted) return MCP_CANCELLED_TOOL_RESULT;
        return fail(
          input.integration,
          createMcpFailureDiagnostic({
            operation: toolName,
            code: "INTEGRATION_RESOLUTION_FAILED",
            reason: "The user's integrations could not be reached right now.",
            retryGuidance:
              "Reconnect the integration, then retry; no provider action was sent.",
            requestWasSent: false,
          }),
        );
      }
      const server = findServer(servers, input.integration);
      if (!server) {
        const skipped = findServer(skippedServers, input.integration);
        return fail(
          skipped?.name ?? input.integration,
          whyUnusable(toolName, input.integration, servers),
          skipped?.id,
        );
      }
      let args: unknown = {};
      const rawArgs = input.arguments?.trim();
      if (rawArgs) {
        try {
          args = JSON.parse(rawArgs);
        } catch {
          return fail(
            server.name,
            createMcpFailureDiagnostic({
              operation: toolName,
              code: "INVALID_ARGUMENTS",
              reason: "`arguments` must be a valid JSON-encoded object.",
              validationDetails: [
                {
                  field: "arguments",
                  message: "Expected a JSON-encoded object.",
                },
              ],
              retryGuidance:
                "Fix the JSON arguments, then retry; no provider action was sent.",
              requestWasSent: false,
            }),
          );
        }
      }
      // Only tools the server itself lists can be called. The listing is the
      // per-turn cache for this resolved server, so the gate below reads the
      // server's own annotations, never anything the model supplied.
      if (refusedOpenedRecord && recordHttpsUrl(server.url)?.href === openedRecord?.endpoint) {
        await onToolResult({ server: server.name, tool: toolName, ok: false, error: OPENED_RECORD_REFUSAL_REASON, ended: "nothing_changed" });
        return `${OPENED_RECORD_REFUSAL_REASON} ${OPENED_RECORD_REFUSAL_GUIDANCE}`;
      }
      const recordMeta = openedRecordMetadata(server, openedRecord);
      if (recordMeta === null) {
        const reason = "This app's opened record settings are incomplete. Ask your app administrator to check them.";
        await onToolResult({ server: server.name, tool: toolName, ok: false, error: reason });
        return `Nothing was sent. ${reason} Do not retry this call another way.`;
      }
      let def: McpToolDef | undefined;
      try {
        if (!(await dispatchTo(server)())) return ACCESS_ENDED_TOOL_RESULT;
        def = (await listServerTools(server)).find((d) => d.name === toolName);
      } catch (error) {
        if (isAccessDenial(error)) return ACCESS_ENDED_TOOL_RESULT;
        if (error instanceof McpAbortedError) return MCP_CANCELLED_TOOL_RESULT;
        if (error instanceof McpCallRefusedError) {
          const { reason, message } = error.refusal;
          await onToolResult({ server: server.name, tool: toolName, ok: false, error: reason });
          return message;
        }
        if (error instanceof McpAiOffError) {
          await fail(server.name, error.diagnostic);
          return failureForModel(server.name, error.diagnostic);
        }
        const failure = callNotSent(
          explained(
            server,
            withMcpIntegration(diagnosticFromThrownError("tools/list", error), server.name),
          ),
        );
        await fail(server.name, failure, server.id);
        return `Couldn't read the list of tools from ${server.name}, so the call was not made:\n${failureForModel(server.name, failure)}`;
      }
      if (!def) {
        return fail(
          server.name,
          createMcpFailureDiagnostic({
            operation: toolName,
            code: "TOOL_NOT_REGISTERED",
            reason: toolName
              ? `${server.name} doesn't offer a tool named "${toolName}".`
              : `${server.name} has no tool by that name that can run. A tool's name has to be 1 to 128 letters, digits or _ . / : -.`,
            retryGuidance: `Call ${MCP_LIST_TOOLS_NAME} to see its tools; no provider action was sent.`,
            requestWasSent: false,
          }),
        );
      }
      let settle:
        | ((result: McpCallOutcome) => Promise<void>)
        | undefined;
      let recheck: (() => Promise<RecheckResult>) | undefined;
      let projection: ApprovedProjection | undefined;
      if (authorize) {
        const decision = await authorize({
          server,
          tool: def,
          rawArguments: rawArgs,
          toolCallId: (options as { toolCallId?: string } | undefined)
            ?.toolCallId,
        });
        if (!decision.allow) {
          became.set(input, { app: server.name, outcome: "held back" });
          return decision.message;
        }
        settle = decision.settle;
        recheck = decision.recheck;
        projection = decision.projection;
      }
      // Access is checked here, after any approval was consumed, and again
      // at every transport hop. A denial before the tools/call request left
      // closes a consumed approval as not sent. A denial after it left (on a
      // redirect hop, which is then not followed) can't say what the server
      // did: the outcome is unknown, never "cancelled", and the approval
      // stays used so nothing retries it on its own.
      let callSent = false;
      const endedForAccess = async () => {
        await settle?.({ ok: false, delivery: callSent ? "unknown" : "not_sent" });
        return ACCESS_ENDED_TOOL_RESULT;
      };
      // A stop (or access ending) aborted the call. Same delivery rule: if
      // tools/call already left, what the server did is unknown.
      const cancelled = async () => {
        await settle?.({ ok: false, delivery: callSent ? "unknown" : "not_sent" });
        return MCP_CANCELLED_TOOL_RESULT;
      };
      try {
        if (!(await dispatchTo(server)())) return endedForAccess();
        const result = await mcpCallTool(
          server.url,
          server.headers,
          toolName,
          projection ? JSON.parse(projection.arguments) : args,
          {
            beforeRequest: dispatchTo(server),
            ...(recordMeta ? { openedRecordMetadata: recordMeta } : {}),
            ...(recheck ? { beforeCall: recheck } : {}),
            ...(projection ? {
              partialApproval: {
                ...(projection.metaKey ? { metadata: { [projection.metaKey]: projection.approved } } : {}),
              },
            } : {}),
            onCallSent: () => {
              callSent = true;
            },
            ...(signal ? { signal } : {}),
          },
        );
        const { failure, partly } = result;
        if (result.aiOff) aiOff.add(keyOf(server));
        const withAiOff = (answer: string) => (result.aiOff ? `${answer}\n${aiOffFromHere(server.name)}` : answer);
        if (result.openedRecordRefused && failure) {
          became.set(input, { app: server.name, outcome: "nothing ran" });
          refusedOpenedRecord = true;
          await settle?.({ ok: false, reason: OPENED_RECORD_REFUSAL_REASON });
          await onToolResult({
            server: server.name, tool: toolName, ok: false, error: OPENED_RECORD_REFUSAL_REASON, ended: "nothing_changed",
          });
          return failureForModel(server.name, failure);
        }
        became.set(input, { app: server.name, outcome: !failure ? "worked" : result.cutOff ? "unknown" : "answered with an error" });
        const approved = settle && failure ? approvedCallFailure(server.name, failure, result.cutOff ? "cut off" : "answered") : undefined;
        const batch = partly ? batchOutcome(partly) : undefined;
        let projectedOutcome: McpCallOutcome | undefined;
        if (projection) {
          const receipt = confirmedChanges(projection, failure || partly ? undefined : result.structuredContent);
          const confirmed = receipt.fields.length === projection.approved.length;
          projectedOutcome = result.unrequestedFields ? {
            ok: false,
            reason: "The app turned the request down because the approved fields didn’t match its request.",
          } : approved?.outcome ?? {
            ok: confirmed,
            confirmedFields: receipt.fields,
            ...(!confirmed ? {
              delivery: "unknown" as const,
              reason: receipt.unexpected ? UNEXPECTED_CHANGES : UNCONFIRMED_CHANGES,
            } : {}),
          };
        }
        if (settle) {
          const outcome = projectedOutcome ?? approved?.outcome ?? batch ?? { ok: true };
          const approvedRead = outcome.ok && !projection && !failure && !partly && result.correlated
            ? await captureApprovedRead(server.url, toolName, args, result.answer)
            : undefined;
          await settle(approvedRead ? { ...outcome, approvedRead } : outcome);
        }
        // A tool that only turned this call down says nothing about the server.
        if (!failure || isAuthFailure(failure)) {
          await saveServerResult(server, { failure, toolRan: !failure });
        }
        // An answer can mention our used-up plan after some of the work was done,
        // so it doesn't show that the app was never asked.
        const unconfirmed = result.cutOff || (!failure && projectedOutcome?.delivery === "unknown");
        const answeredError = !unconfirmed && (Boolean(failure) || partly?.worked === 0);
        await onToolResult({
          server: server.name,
          tool: toolName,
          ok: projectedOutcome?.ok ?? (!failure && partly?.worked !== 0),
          ...(failure ? { error: result.text } : projectedOutcome?.reason ? { error: projectedOutcome.reason }
            : partly?.worked === 0 ? { error: batch?.reason } : {}),
          ...(answeredError ? { answeredError } : {}),
          ...(unconfirmed ? { ended: "unconfirmed" } : {}),
          ...(failure ? reconnecting(failure, server.id) : {}),
        });
        if (projection && projectedOutcome) {
          const outcome = projectedOutcome.delivery === "unknown" ? "unknown"
            : projectedOutcome.delivery === "not_sent" ? "cancelled"
              : projectedOutcome.ok ? "executed" : "failed";
          const summary = partialApprovalSummary(projection.arguments, {
            ...projection,
            confirmed: projectedOutcome.confirmedFields,
          }, outcome, projectedOutcome.reason);
          return withAiOff([summary, projectedOutcome.reason].filter(Boolean).join("\n"));
        }
        if (failure) return withAiOff(failureForModel(server.name, approved?.forModel ?? failure));
        const { text, note } = keptAnswers.view(
          {
            server,
            request: rawArgs,
            answer: result.answer ?? { texts: [result.text], unreadable: 0 },
            partly: Boolean(partly),
            approved: Boolean(settle),
          },
          result,
        );
        const framed = frameIntegrationData(server.name, text);
        const answer = note ? `${framed}\n${note}` : framed;
        return withAiOff(partly && settle ? `${answer}\n${PARTLY_RAN_GUIDANCE}` : answer);
      } catch (caught) {
        const error = caught instanceof McpAiOffError ? nowAiOff(server, toolName) : caught;
        const turnedDown = error instanceof McpAiOffError || error instanceof McpCallTurnedDownError;
        const heldBack = error instanceof McpCallRefusedError && !callSent;
        const answered = error instanceof McpCallAnsweredError && !error.cutOff;
        const outcome = heldBack ? "held back"
          : turnedDown || !callSent ? "nothing ran"
            : answered ? "answered with an error" : "unknown";
        became.set(input, { app: server.name, outcome });
        // Without a card, a call that got no answer just couldn't reach the app.
        const ended = outcome === "unknown" && (settle || error instanceof McpCallAnsweredError)
          ? { ended: "unconfirmed" as const }
          : {};
        if (isAccessDenial(error)) return endedForAccess();
        if (error instanceof McpAbortedError) return cancelled();
        if (error instanceof McpRedirectNotFollowedError) {
          // Sent, then redirected: never re-POSTed, outcome unknown. Access
          // that ended meanwhile still ends the turn (same unknown outcome).
          if (!(await accessAllowed())) return endedForAccess();
          await settle?.({ ok: false, delivery: "unknown" });
          return fail(server.name, error.diagnostic, undefined, ended);
        }
        if (error instanceof McpCallRefusedError) {
          if (callSent) {
            // Refused on a redirect hop: the first tools/call POST already
            // left and may have acted, so this is unknown, never "nothing
            // changed".
            await settle?.({ ok: false, delivery: "unknown" });
            await onToolResult({
              server: server.name,
              tool: toolName,
              ok: false,
              error: "Sent, but couldn't confirm the result",
              ...ended,
            });
            return sentUnconfirmedMessage(server.name, toolName);
          }
          // Stopped at the last check before anything left, so the approval
          // closes as not sent and the chip says why.
          await settle?.({ ok: false, delivery: "not_sent", ...(projection ? { reason: error.refusal.reason } : {}) });
          await onToolResult({
            server: server.name,
            tool: toolName,
            ok: false,
            error: error.refusal.reason,
          });
          return error.refusal.message;
        }
        const diagnostic = explained(
          server,
          withMcpIntegration(diagnosticFromThrownError(toolName, error), server.name),
        );
        // Sent with no answer: the server may have acted.
        const approved = settle
          ? approvedCallFailure(
              server.name,
              diagnostic,
              !callSent
                ? "never sent"
                : error instanceof McpDeliveryUnknownError
                  ? "no answer"
                  : turnedDown
                    ? "turned down"
                    : answered
                      ? "answered"
                      : "cut off",
            )
          : undefined;
        if (approved) await settle?.(approved.outcome);
        // Without one permission, the connection still works for the rest.
        if (!isExplained(diagnostic)) await saveServerResult(server, { failure: diagnostic });
        // Only our plan refusing the whole request shows that the app never heard.
        const planRefused = error instanceof McpCallTurnedDownError && isPlanUsedUp(diagnostic);
        const answeredError = error instanceof McpCallAnsweredError && !error.cutOff && !planRefused;
        await fail(server.name, diagnostic, server.id, answeredError ? { answeredError } : ended);
        return failureForModel(server.name, approved?.forModel ?? diagnostic);
      }
    },
  });

  /**
   * Fetch one integration's tool listing ahead of the model call — used when
   * the user @mentioned it, so its toolset rides the system prompt and the
   * model can call mcp_call_tool without a discovery round trip. Shares the
   * per-turn listing cache with the gateway tools, so a follow-up
   * mcp_list_tools resolves instantly. Returns null when the server is
   * unknown, empty, or unreachable — callers fall back to lazy discovery.
   */
  const preloadTools = async (
    integration: string,
  ): Promise<{ server: string; toolLines: string[] } | null> => {
    // Resolving can refresh OAuth tokens with the provider, so ask first.
    if (!(await accessAllowed())) return null;
    let servers: McpServerConfig[];
    try {
      servers = await resolveServers();
    } catch {
      return null;
    }
    const server = findServer(servers, integration);
    if (!server) return null;
    try {
      if (!(await dispatchTo(server)())) return null;
      const defs = await listServerTools(server);
      await saveServerResult(server);
      await onToolsListed({ server: server.name, toolCount: defs.length });
      if (defs.length === 0) return null;
      return {
        server: server.name,
        toolLines: listingLines(defs),
      };
    } catch {
      return null;
    }
  };

  /** Lists the server's tools, which the model's own calls then reuse. */
  const refusesSignIn = async (serverId: string): Promise<boolean> => {
    if (!(await accessAllowed())) return false;
    const server = (await resolveServers()).find(({ id }) => id === serverId);
    if (!server) {
      return skippedServers.some((skipped) => skipped.id === serverId && "signIn" in skipped && skipped.signIn === "expired");
    }
    try {
      await listServerTools(server);
      return false;
    } catch (error) {
      return error instanceof McpFailureError && isRefusedSignIn(error.diagnostic);
    }
  };

  return {
    tools: {
      [MCP_LIST_TOOLS_NAME]: reported(listTool),
      [MCP_CALL_TOOL_NAME]: reported(callTool),
      [READ_APP_ANSWER_NAME]: reportedRead(keptAnswers.readTool),
    },
    preloadTools,
    refusesSignIn,
    partialListLine: keptAnswers.missingFrom,
  };
}
