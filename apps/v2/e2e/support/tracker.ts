import { createHash } from "node:crypto";

/* An MCP server someone adds by its address. It takes a key or a sign-in,
   which it handles itself, and has one tool. It keeps what was asked with each
   key and token, for a test to read. */

export const TRACKER_HOST = "tracker.e2e.invalid";
export const TRACKER_URL = `https://${TRACKER_HOST}`;
/** Works as it is, and with anything added to it. */
export const TRACKER_KEY = "a-good-key";
/** The token a sign-in ends with, by the code its page handed back. */
export const trackerToken = (code: string) => `a-good-token-${code}`;

type Message = { id?: number; method: string; params?: { arguments?: { site?: string } } };

const asked = new Map<string, string[]>();
const revoked = new Set<string>();
const down = new Set<string>();

/** From now on it is out of order for whoever has this key. */
export const takeTrackerDown = (secret: string) => void down.add(secret);

const aiOff = new Set<string>();
/** The code it refuses with once its AI access is turned off. The backend's
 *  FES_CONNECTED_APPS says so (backend.ts). */
export const AI_OFF_CODE = "AI_DISABLED";
export const setTrackerAi = (secret: string, on: boolean) => void (on ? aiOff.delete(secret) : aiOff.add(secret));

/** Every request made with this key or token, in order. */
export const askedOfTracker = (secret: string | null): string[] => asked.get(secret ?? "") ?? [];

const note = (secret: string, request: string) => asked.set(secret, [...askedOfTracker(secret), request]);

const RESULTS: Record<string, unknown> = {
  initialize: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "Tracker", version: "1" },
  },
  "tools/list": {
    tools: [{ name: "find_assets", description: "Find assets", inputSchema: { type: "object" } }],
  },
  "tools/call": { content: [{ type: "text", text: "Boiler 4 is due on Friday." }] },
};

/** Sites that Tracker answers with an error: one where it turns the whole call
 *  down, and one where it doesn't say how far it got. */
export const CLOSED_SITE = "Closed site";
export const BROKEN_SITE = "Broken site";
const ERRORS: Record<string, object> = {
  [CLOSED_SITE]: { error: { code: -32602, message: "You can't open equipment at this site." } },
  [BROKEN_SITE]: {
    result: {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: { code: 403, message: "Something went wrong halfway." } }) }],
    },
  },
};

export async function answerTracker(request: Request): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case "/":
      return new Response("<h1>Tracker</h1>", { headers: { "Content-Type": "text/html" } });
    case "/mcp":
      return await answerMcp(request);
    case "/.well-known/oauth-protected-resource/mcp":
      return Response.json({ resource: `${TRACKER_URL}/mcp`, authorization_servers: [TRACKER_URL] });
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

async function answerMcp(request: Request): Promise<Response> {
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
  const error = method === "tools/call" ? ERRORS[params?.arguments?.site ?? ""] : undefined;
  return Response.json({ jsonrpc: "2.0", id, ...(error ?? { result: RESULTS[method] }) });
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
