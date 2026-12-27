import { createHash } from "node:crypto";

/* An MCP server someone adds by its address. It takes a key or a sign-in,
   which it handles itself, and has one tool. */

export const TRACKER_HOST = "tracker.e2e.invalid";
export const TRACKER_URL = `https://${TRACKER_HOST}`;
export const TRACKER_KEY = "a-good-key";
const TOKEN = "a-good-token";

type Message = { id?: number; method: string };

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
        code_challenge_methods_supported: ["S256"],
      });
    case "/register":
      return Response.json({ client_id: "fes-ai" }, { status: 201 });
    case "/token":
      return await answerToken(request);
    default:
      return new Response("Not found", { status: 404 });
  }
}

async function answerMcp(request: Request): Promise<Response> {
  const key = request.headers.get("Authorization");
  if (key !== `Bearer ${TRACKER_KEY}` && key !== `Bearer ${TOKEN}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const { id, method }: Message = await request.json();
  if (id === undefined) return new Response(null, { status: 202 });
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
  return Response.json({ access_token: TOKEN, token_type: "Bearer", expires_in: 3600 });
}
