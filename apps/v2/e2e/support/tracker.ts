import { createHash } from "node:crypto";

/* An MCP server someone adds by its address. It takes a key or a sign-in,
   which it handles itself, and has one tool. It keeps what was asked with each
   key and token, for a test to read. */

export const TRACKER_HOST = "tracker.e2e.invalid";
export const TRACKER_URL = `https://${TRACKER_HOST}`;
/** Works as it is, and with anything added to it. */
export const TRACKER_KEY = "a-good-key";
/** Works too, but every search gets an error for an answer. */
export const TRACKER_KEY_NO_ASSETS = `${TRACKER_KEY}-no-assets`;
/** The token a sign-in ends with, by the code its page handed back. */
export const trackerToken = (code: string) => `a-good-token-${code}`;

type Message = { id?: number; method: string };

const asked = new Map<string, string[]>();
const revoked = new Set<string>();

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
  const { id, method }: Message = await request.json();
  note(secret, method);
  if (!good || revoked.has(secret)) return new Response("Unauthorized", { status: 401 });
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === "tools/call" && secret === TRACKER_KEY_NO_ASSETS) {
    return Response.json({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "Site not found." }] } });
  }
  return Response.json({ jsonrpc: "2.0", id, result: RESULTS[method] });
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
