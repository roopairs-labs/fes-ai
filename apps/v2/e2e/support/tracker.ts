import { createHash } from "node:crypto";

/* An MCP server someone adds by its address. It takes a key or a sign-in,
   which it handles itself, and has one tool. It keeps what was asked with each
   key and token, for a test to read. */

export const TRACKER_HOST = "tracker.e2e.invalid";
export const TRACKER_URL = `https://${TRACKER_HOST}`;
/** The same server at a second address. The backend checks the sign-in there
 *  before each reply (backend.ts). */
export const CHECKED_TRACKER_URL = `${TRACKER_URL}/checked`;
/** Works as it is, and with anything added to it. */
export const TRACKER_KEY = "a-good-key";
export const OPENED_RECORD_META = "tracker.example/opened-record";
export const TRACKER_APPROVED_FIELDS_META = "tracker.example/approved-fields";
export const trackerRecordKey = (browser: string) => `${TRACKER_KEY}-late-record-${browser}`;
/** The token a sign-in ends with, by the code its page handed back. */
export const trackerToken = (code: string) => `a-good-token-${code}`;

type CallParams = {
  name?: string;
  arguments?: { site?: string; jobId?: string; showLabel?: boolean; changes?: Record<string, unknown> };
  _meta?: { [OPENED_RECORD_META]?: { kind?: string; id?: string }; [TRACKER_APPROVED_FIELDS_META]?: string[] };
};
type Message = { id?: number; method: string; params?: CallParams };

const asked = new Map<string, string[]>();
const lastRecordCalls = new Map<string, CallParams>();
const revoked = new Set<string>();
const down = new Set<string>();

/** From now on it is out of order for whoever has this key. */
export const takeTrackerDown = (secret: string) => void down.add(secret);

/** Ends a sign-in for good, as an app does when access is turned off and on. */
export const endTrackerSignIn = (token: string) => void revoked.add(token);

const aiOff = new Set<string>();
/** The code it refuses with once its AI access is turned off. The backend's
 *  FES_CONNECTED_APPS says so (backend.ts). */
export const AI_OFF_CODE = "AI_DISABLED";
export const setTrackerAi = (secret: string, on: boolean) => void (on ? aiOff.delete(secret) : aiOff.add(secret));

/** Every request made with this key or token, in order. */
export const askedOfTracker = (secret: string | null): string[] => asked.get(secret ?? "") ?? [];
export const lastRecordCall = (secret: string | null): CallParams | null => lastRecordCalls.get(secret ?? "") ?? null;

const note = (secret: string, request: string) => asked.set(secret, [...askedOfTracker(secret), request]);

const RESULTS: Record<string, unknown> = {
  initialize: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "Tracker", version: "1" },
  },
  "tools/list": { tools: [{ name: "find_assets", description: "Find assets", inputSchema: { type: "object" } }] },
  "tools/call": { content: [{ type: "text", text: "Boiler 4 is due on Friday." }] },
};

/** Sites that Tracker answers with an error: one where it turns the whole call
 *  down, one where it doesn't say how far it got, and one where it cuts the call
 *  off and says it can't tell. */
export const CLOSED_SITE = "Closed site";
export const BROKEN_SITE = "Broken site";
export const CUT_OFF_SITE = "Cut-off site";
const ERRORS: Record<string, object> = {
  [CLOSED_SITE]: { error: { code: -32602, message: "You can't open equipment at this site." } },
  [BROKEN_SITE]: {
    result: {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: { code: 403, message: "Something went wrong halfway." } }) }],
    },
  },
};
ERRORS[CUT_OFF_SITE] = { error: { code: -32001, message: "The call was cut off.", data: { outcome: "unknown" } } };
/** The same two answers for another test: replies to an approved call are found
 *  by its site. */
export const LOCKED_SITE = "Locked shop";
export const HALFWAY_SITE = "Halfway shop";
ERRORS[LOCKED_SITE] = ERRORS[CLOSED_SITE]!;
ERRORS[HALFWAY_SITE] = ERRORS[BROKEN_SITE]!;

/** A site with more equipment than fits in front of the model, one where Tracker
 *  sends the first page of its list, and one where it stops at a round number
 *  and doesn't say whether that's all. */
export const LONG_SITE = "Long site";
export const PAGED_SITE = "Paged site";
export const ROUND_SITE = "Round site";
export const LONG_LIST = 1_203;
const assets = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `asset-${index + 1}`,
    kind: index % 3 === 0 ? "Boiler" : "Cooler",
    repairs: index % 2 === 0 ? 19.99 : "-0.50",
    note: "Checked in the spring, runs as it should",
  }));
const LISTS: Record<string, () => object> = {
  [LONG_SITE]: () => ({ assets: assets(LONG_LIST), has_more: false }),
  [PAGED_SITE]: () => ({ assets: assets(100), total_count: 320 }),
  [ROUND_SITE]: () => ({ assets: assets(100) }),
};
/** The same server at a second address, where a list stands in a marked block
 *  with a line about it above (FES_CONNECTED_APPS in backend.ts). At one site
 *  the block is never closed. */
export const MARKED_PATH = "/marked-mcp";
export const MARKERS = { start: "<<assets>>", end: "<<end of assets>>" };
export const UNCLOSED_SITE = "Unclosed site";
const marked = (site: string) => {
  const lines = ['{"ok":true,"total":320,"has_more":true}', MARKERS.start, JSON.stringify(assets(100))];
  const text = [...lines, ...(site === UNCLOSED_SITE ? [] : [MARKERS.end])].join("\n");
  return { result: { content: [{ type: "text", text }] } };
};
const listed = (list: object) => ({ result: { content: [{ type: "text", text: JSON.stringify(list) }] } });

export async function answerTracker(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case "/":
      return new Response("<h1>Tracker</h1>", { headers: { "Content-Type": "text/html" } });
    case "/mcp":
    case "/checked":
      return await answerMcp(request);
    case MARKED_PATH:
      return await answerMcp(request, marked);
    case "/.well-known/oauth-protected-resource/mcp":
      return Response.json({ resource: `${TRACKER_URL}/mcp`, authorization_servers: [TRACKER_URL] });
    case "/.well-known/oauth-protected-resource/checked":
      return Response.json({ resource: CHECKED_TRACKER_URL, authorization_servers: [TRACKER_URL] });
    case "/.well-known/oauth-authorization-server":
      return Response.json({
        issuer: TRACKER_URL,
        authorization_endpoint: `${TRACKER_URL}/authorize`,
        token_endpoint: `${TRACKER_URL}/token`,
        registration_endpoint: `${TRACKER_URL}/register`,
        revocation_endpoint: `${TRACKER_URL}/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    case "/register":
      return Response.json({ client_id: "fes-ai" }, { status: 201 });
    case "/token":
      return await answerToken(request);
    case "/revoke": {
      const token = new URLSearchParams(await request.text()).get("token") ?? "";
      note(token, "revoke");
      revoked.add(token);
      return new Response(null, { status: 200 });
    }
    default:
      return new Response("Not found", { status: 404 });
  }
}

async function answerMcp(request: Request, answer?: (site: string) => object): Promise<Response> {
  const secret = (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
  const good = secret.startsWith(TRACKER_KEY) || secret.startsWith(trackerToken(""));
  if (down.has(secret)) return new Response("Service unavailable", { status: 503 });
  const { id, method, params }: Message = await request.json();
  note(secret, method);
  if (!good || revoked.has(secret)) return new Response("Unauthorized", { status: 401 });
  if (aiOff.has(secret)) {
    return Response.json({ error: { code: AI_OFF_CODE, message: "AI access is turned off." } }, { status: 403 });
  }
  if (id === undefined) return new Response(null, { status: 202 });
  if (secret.startsWith(trackerRecordKey(""))) {
    if (method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: { tools: [{
          name: "update_job",
          description: "Update one job",
          inputSchema: {
            type: "object",
            properties: {
              jobId: { type: "string" },
              showLabel: { type: "boolean" },
              changes: {
                type: "object",
                properties: { status: { type: "string" }, note: { type: "string" } },
                additionalProperties: false,
              },
            },
            required: ["jobId"],
          },
        }] },
      });
    }
    if (method === "tools/call" && params?.name === "update_job") {
      return Response.json({ jsonrpc: "2.0", id, result: recordChange(secret, params) });
    }
  }
  const site = method === "tools/call" ? (params?.arguments?.site ?? "") : "";
  if (answer && method === "tools/call") return Response.json({ jsonrpc: "2.0", id, ...answer(site) });
  const list = LISTS[site]?.();
  return Response.json({ jsonrpc: "2.0", id, ...(ERRORS[site] ?? (list ? listed(list) : { result: RESULTS[method] })) });
}

function recordChange(secret: string, params: CallParams) {
  lastRecordCalls.delete(secret);
  if (lastRecordCalls.size >= 32) {
    const oldest = lastRecordCalls.keys().next().value;
    if (oldest !== undefined) lastRecordCalls.delete(oldest);
  }
  lastRecordCalls.set(secret, params);
  const record = params._meta?.[OPENED_RECORD_META];
  if (record && (record.kind !== "job" || record.id !== params.arguments?.jobId)) {
    return {
      isError: true,
      content: [{
        type: "text",
        text: JSON.stringify({ ok: false, kind: "different_record", message: "Fixture record refusal." }),
      }],
    };
  }
  return { content: [{
    type: "text",
    text: JSON.stringify({
      id: params.arguments?.jobId,
      ...(params.arguments?.showLabel !== false ? { label: "Job 2098" } : {}),
      status: "updated",
    }),
  }] };
}

/** The page someone allows FES AI on. The browser shows it, not this server,
 *  and its code is the challenge the sign-in started with. */
export function signInPage(address: string): string {
  const asked = new URL(address).searchParams;
  const back = new URL(asked.get("redirect_uri")!);
  back.searchParams.set("state", asked.get("state")!);
  back.searchParams.set("code", asked.get("code_challenge")!);
  return `<h1>Tracker</h1><a href="${back.href.replaceAll("&", "&amp;")}">Allow FES AI</a>`;
}

async function answerToken(request: Request): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
  if (proof !== form.get("code")) return Response.json({ error: "invalid_grant" }, { status: 400 });
  return Response.json({ access_token: trackerToken(proof), token_type: "Bearer", expires_in: 3600 });
}
