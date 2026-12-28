/* Composio, as far as connecting one app goes: a sign-in link, the account it
   makes, and an MCP address for the app's tools. It keeps what was asked about
   each account, for a test to read. */

export const COMPOSIO_HOST = "backend.composio.dev";
/** Where someone signs in to an app. The browser shows it, not this server. */
export const COMPOSIO_SIGN_IN = "https://connect.composio.e2e.invalid";

type Account = {
  userId: string;
  toolkit: string;
  /** What was asked about this account and its sessions, in order. */
  asked: string[];
};
type Session = Omit<Account, "asked"> & { accountId?: string };
type Message = { id?: number; method: string };

const accounts = new Map<string, Account>();
const sessions = new Map<string, Session>();

const RESULTS: Record<string, unknown> = {
  initialize: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "Composio", version: "1" },
  },
  "tools/list": {
    tools: [
      {
        name: "GMAIL_FETCH_EMAILS",
        description: "Fetch emails",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
    ],
  },
  "tools/call": { content: [{ type: "text", text: "One email, from the landlord." }] },
};

/** Every request about the accounts of one person. */
export const askedOfComposio = (userId: string | null): string[] =>
  [...accounts.values()].filter((account) => account.userId === userId).flatMap(({ asked }) => asked);

export async function answerComposio(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const parts = pathname.replace("/api/v3.1/", "/").split("/").slice(1);
  if (parts[0] === "connected_accounts") return answerAccounts(request, parts, searchParams);
  if (parts[0] === "tool_router") return await answerSessions(request, parts);
  return notFound();
}

function answerAccounts(request: Request, [, id, action]: string[], query: URLSearchParams): Response {
  if (!id) {
    const listed = query.get("connected_account_ids") ?? "";
    const owned = accounts.get(listed)?.userId === query.get("user_ids");
    return Response.json({ items: owned ? [{ id: listed }] : [] });
  }
  const account = accounts.get(id);
  if (!account) return notFound();
  if (action === "revoke") {
    account.asked.push("revoke the account");
    return Response.json({ revoked_tokens: ["access_token"], connected_account: { id, status: "REVOKED" } });
  }
  if (request.method === "DELETE") {
    account.asked.push("delete the account");
    return Response.json({ success: true });
  }
  return Response.json({
    id,
    toolkit: { slug: account.toolkit },
    status: "ACTIVE",
    state: { authScheme: "OAUTH2", val: { displayName: "sam@example.com" } },
  });
}

async function answerSessions(request: Request, [, id, action]: string[]): Promise<Response> {
  if (id === "session") return await answerSession(request, new URL(request.url).pathname.split("/").slice(5));
  const session = sessions.get(id);
  if (!session || action !== "mcp") return notFound();
  const { id: messageId, method }: Message = await request.json();
  accounts.get(session.accountId ?? "")?.asked.push(method);
  if (messageId === undefined) return new Response(null, { status: 202 });
  return Response.json({ jsonrpc: "2.0", id: messageId, result: RESULTS[method] });
}

/** What our backend does with a session, with our key. */
async function answerSession(request: Request, [id, action]: string[]): Promise<Response> {
  if (!id) {
    const { user_id: userId, toolkits, connected_accounts: pinned } = await request.json();
    const toolkit: string = toolkits.enable[0];
    const sessionId = `trs_${crypto.randomUUID()}`;
    sessions.set(sessionId, { userId, toolkit, accountId: pinned?.[toolkit]?.[0] });
    return Response.json({
      session_id: sessionId,
      mcp: { url: `https://${COMPOSIO_HOST}/tool_router/${sessionId}/mcp` },
    });
  }
  const session = sessions.get(id);
  if (!session) return notFound();
  if (request.method === "DELETE") {
    accounts.get(session.accountId ?? "")?.asked.push("delete the session");
    sessions.delete(id);
    return Response.json({ success: true });
  }
  if (action !== "link") return notFound();
  const { callback_url: callback } = await request.json();
  const accountId = `ca_${crypto.randomUUID()}`;
  accounts.set(accountId, { userId: session.userId, toolkit: session.toolkit, asked: [] });
  const back = new URL(callback);
  back.searchParams.set("status", "success");
  back.searchParams.set("connected_account_id", accountId);
  return Response.json({
    redirect_url: `${COMPOSIO_SIGN_IN}/?${new URLSearchParams({ back: back.href })}`,
    connected_account_id: accountId,
  });
}

const notFound = () => Response.json({ error: { message: "Not found" } }, { status: 404 });
