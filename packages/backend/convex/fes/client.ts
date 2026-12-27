import { readTextCapped, ResponseTooLargeError } from "../inference/urlSafety";
import { callOutbound, isTransientStatus, OutboundTimeoutError } from "../outbound/call";
import { FES_TOOLS, type FesToolName, type FesToolOutput } from "./schemas";

/* A small typed client for FES Directory's read-only MCP endpoint
   (fes.directory/mcp/fes). Streamable HTTP is JSON-RPC over POST, so this is
   `initialize` + `tools/call` with fetch. The answer is parsed with the tool's
   zod schema here, at the boundary; everything past this file trusts the type.
   Every failure becomes a FesDirectoryError with a fixed message a person can
   read. Upstream wording never reaches that message, which goes to the model
   and into the saved phase. The directory's own errors are logged by code.
   Every tool only reads, so a lookup that hits a passing fault is asked once
   more, inside the same time limit. */

const PROTOCOL_VERSION = "2025-06-18";
/** For the whole lookup: the handshake, the answer and any second try. */
const DEFAULT_TIMEOUT_MS = 10_000;
/** The most of one answer we read, the same as for a connected app. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

export type FesErrorCode =
  | "not_configured"
  | "timeout"
  | "unreachable"
  | "rate_limited"
  | "unauthorized"
  | "server"
  | "tool"
  | "not_found"
  | "bad_response";

export class FesDirectoryError extends Error {
  constructor(
    readonly code: FesErrorCode,
    message: string,
    /** A passing fault: the same lookup may well work a moment later. */
    readonly transient = false,
  ) {
    super(message);
    this.name = "FesDirectoryError";
  }
}

export type FesClientConfig = {
  url: string;
  /** Optional bearer key so busy chats get a higher rate limit. Never logged. */
  token?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

export type FesClient = {
  /** Gets the handshake done ahead of a lookup that is on its way. A failure
      here is no failure yet: the lookup tries again by itself. */
  prepare(stop?: AbortSignal): void;
  /** `stop` ends the lookup early: the signal of the reply waiting for it. */
  call<T extends FesToolName>(
    tool: T,
    args: Record<string, unknown>,
    stop?: AbortSignal,
  ): Promise<FesToolOutput<T>>;
};

type RpcMessage = {
  id?: number | string;
  result?: unknown;
  error?: { code?: number };
};

/** Read the env once per call site. Returns null when FES isn't set up. */
export function fesConfigFromEnv(): FesClientConfig | null {
  const url = process.env.FES_DIRECTORY_MCP_URL?.trim();
  if (!url) return null;
  const token = process.env.FES_DIRECTORY_MCP_TOKEN?.trim();
  return { url, ...(token ? { token } : {}) };
}

export function createFesClient(config: FesClientConfig): FesClient {
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const headers = (sessionId?: string): Record<string, string> => ({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
    ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
  });

  const post = async (
    body: object,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await doFetch(config.url, {
        method: "POST",
        headers: headers(sessionId),
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      throw transportError(error, signal);
    }
    if (!response.ok) throw httpError(response.status);
    return response;
  };

  /** Returns the session to name in later requests, if the server keeps one. */
  const handshake = async (signal: AbortSignal): Promise<string | undefined> => {
    const init = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "fes-ai", version: "1.0.0" },
        },
      },
      signal,
    );
    const sessionId = init.headers.get("mcp-session-id") ?? undefined;
    const initMessage = await readRpcMessage(init, 1);
    if (initMessage?.error) throw rpcError(initMessage.error);

    /* Stateless servers ignore the ack; stateful ones need it. */
    await post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      signal,
      sessionId,
    ).catch(() => {});
    return sessionId;
  };

  /* One handshake serves every lookup of this client, so of one chat turn. A
     lookup that fails drops it, and the next try starts from the beginning. */
  let ready: Promise<string | undefined> | undefined;

  const exchange = async <T extends FesToolName>(
    tool: T,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<FesToolOutput<T>> => {
    try {
      const sessionId = await (ready ??= handshake(signal));
      const response = await post(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: tool, arguments: args },
        },
        signal,
        sessionId,
      );
      const message = await readRpcMessage(response, 2);
      if (!message) {
        throw new FesDirectoryError(
          "bad_response",
          "FES Directory sent an empty answer.",
        );
      }
      if (message.error) throw rpcError(message.error);
      return parseToolResult(tool, message.result);
    } catch (error) {
      ready = undefined;
      /* Reading a body can stall or drop after the headers arrived, and the
         deadline aborts it too, so it fails the same way a fetch does. */
      if (error instanceof FesDirectoryError) throw error;
      if (error instanceof ResponseTooLargeError) {
        throw new FesDirectoryError(
          "bad_response",
          "FES Directory's answer was too long to read. Try again shortly.",
        );
      }
      throw transportError(error, signal);
    }
  };

  return {
    prepare(stop) {
      if (ready) return;
      ready = callOutbound("FES Directory", handshake, { timeoutMs, signal: stop });
      ready.catch(() => {});
    },
    async call(tool, args, stop) {
      try {
        return await callOutbound(
          "FES Directory",
          (signal) => exchange(tool, args, signal),
          {
            timeoutMs,
            retryIf: (error) => error instanceof FesDirectoryError && error.transient,
            signal: stop,
          },
        );
      } catch (error) {
        if (error instanceof OutboundTimeoutError) throw timeoutError();
        throw error;
      }
    },
  };
}

/** Pull the structured payload out of a tools/call result and parse it. */
export function parseToolResult<T extends FesToolName>(
  tool: T,
  result: unknown,
): FesToolOutput<T> {
  const record = (result ?? {}) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = (record.content ?? [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n")
    .trim();

  if (record.isError) {
    const code = TOOL_ERROR_CODE.exec(text)?.[0];
    logDetail(`${tool} tool error`, code);
    throw toolError(tool, code);
  }

  let payload = record.structuredContent;
  if (payload === undefined && text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }
  if (payload === undefined) {
    throw new FesDirectoryError(
      "bad_response",
      "FES Directory sent an empty answer.",
    );
  }

  const parsed = FES_TOOLS[tool].output.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    logDetail(
      `${tool} answer off contract`,
      `${issue?.path.join(".") || "result"}: ${issue?.message ?? "invalid"}`,
    );
    throw new FesDirectoryError(
      "bad_response",
      "FES Directory sent an answer this app can't read yet. Try again later.",
    );
  }
  return parsed.data as FesToolOutput<T>;
}

/* The directory opens a tool error with its code ("NOT_FOUND: No published
   company has the slug …"). Only the code is used, here and in the log. */
const TOOL_ERROR_CODE = /^[A-Z]+(?:_[A-Z]+)*(?=:|$)/;

function toolError(tool: FesToolName, code: string | undefined): FesDirectoryError {
  if (code !== "NOT_FOUND") {
    return new FesDirectoryError("tool", "FES Directory couldn't look that up with those details.");
  }
  switch (tool) {
    case "get_company":
      return new FesDirectoryError("not_found", "No exact match for that company in FES Directory.");
    case "get_brand":
      return new FesDirectoryError("not_found", "No exact match for that brand in FES Directory.");
    default:
      return new FesDirectoryError(
        "not_found",
        "FES Directory couldn't find one of those details. Check the name, ZIP or place.",
      );
  }
}

/** One JSON-RPC message by id, from a JSON body or an SSE stream. */
async function readRpcMessage(
  response: Response,
  id: number,
): Promise<RpcMessage | null> {
  const body = await readTextCapped(response, MAX_ANSWER_BYTES);
  if (!body.trim()) return null;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    try {
      return JSON.parse(body) as RpcMessage;
    } catch {
      throw new FesDirectoryError(
        "bad_response",
        "FES Directory sent something that isn't JSON.",
      );
    }
  }
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data) continue;
    try {
      const message = JSON.parse(data) as RpcMessage;
      if (message.id === id) return message;
    } catch {
      /* keepalives and comments */
    }
  }
  return null;
}

function timeoutError(): FesDirectoryError {
  return new FesDirectoryError(
    "timeout",
    "FES Directory took too long to answer. Try again in a moment.",
  );
}

/** A failed fetch or body read: the deadline, or a dropped connection. */
function transportError(error: unknown, signal: AbortSignal): FesDirectoryError {
  if (signal.aborted) return timeoutError();
  logDetail("connection failed", errorText(error));
  return new FesDirectoryError(
    "unreachable",
    "Couldn't reach FES Directory. Try again in a moment.",
    true,
  );
}

function httpError(status: number): FesDirectoryError {
  if (status === 429) {
    return new FesDirectoryError(
      "rate_limited",
      "FES Directory is getting a lot of questions right now. Try again in a minute.",
    );
  }
  if (status === 401 || status === 403) {
    return new FesDirectoryError(
      "unauthorized",
      "FES Directory turned down this app's key. An admin needs to check the FES Directory settings.",
    );
  }
  if (status === 404) {
    return new FesDirectoryError(
      "unreachable",
      "FES Directory's tool endpoint wasn't found. An admin needs to check FES_DIRECTORY_MCP_URL.",
    );
  }
  return new FesDirectoryError(
    "server",
    `FES Directory had a problem (HTTP ${status}). Try again shortly.`,
    isTransientStatus(status),
  );
}

function rpcError(error: { code?: number }) {
  logDetail(`rpc error ${error.code ?? "?"}`);
  return error.code === -32602
    ? new FesDirectoryError(
        "tool",
        "FES Directory didn't accept those search details.",
      )
    : new FesDirectoryError(
        "server",
        "FES Directory had a problem answering. Try again shortly.",
      );
}

/** For the server log only, with URLs and tokens in the detail masked. */
function logDetail(what: string, detail?: string) {
  console.warn(`[fes] ${what}${detail ? `: ${clip(redact(detail), 300)}` : ""}`);
}

function redact(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(/\b(bearer|basic)\s+\S+/gi, "$1 [redacted]")
    .replace(/\b(token|key|secret|password|auth)(\s*[=:]\s*)\S+/gi, "$1$2[redacted]");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
