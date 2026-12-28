import { afterEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { alwaysSends, gmailChat, LIST, type Chat } from "../agentKit/approvalChat.fixtures";

// What Composio answers for an app whose sign-in was taken back. The tool list
// still loads, because it takes FES AI's own key. Only a call finds out.

/** A failed call as Composio sends it. docs.composio.dev/docs/changelog/2026/01/07,
 *  and its hosted MCP server in github.com/ComposioHQ/composio/issues/4962. */
const refused = (status_code: number, message: string, reason: string) => ({
  successful: false,
  data: {
    http_error: `${status_code} Client Error: ${reason} for url: https://gmail.googleapis.com/gmail/v1/users/me/messages`,
    message,
    status_code,
  },
  error: message,
});
const EXPIRED = refused(401, "Invalid Credentials", "Unauthorized");
const NOT_SHARED = refused(403, "The user does not have sufficient permissions for this file.", "Forbidden");
/** Composio's refusal once our plan's calls are used up (tests/planLimit.test.ts). */
const USED_UP = {
  successful: false,
  data: {},
  error: {
    message: "You have reached the free tool call limit for the Hobby plan. Please upgrade your plan.",
    code: 5509,
    slug: "Metering_FreeAllowanceExhausted",
    status: 402,
  },
};
const WORKED = { successful: true, data: { messages: [] }, error: null };

const reads = alwaysSends({ tool: LIST, args: "{}" });

/** Gmail answers every call with this, marked as an MCP error or not. */
function gmailAnswers(answer: object, isError?: boolean) {
  const rest = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method !== "tools/call") return await rest(input, init);
    const result = {
      content: [{ type: "text", text: JSON.stringify(answer) }],
      ...(isError ? { isError } : {}),
    };
    return Response.json({ jsonrpc: "2.0", id: body.id, result });
  });
}

const row = (chat: Chat) => chat.t.run((ctx) => ctx.db.get(chat.serverId));
const card = async (chat: Chat) => {
  const { connections } = await chat.as.query(api.connectors.overview.overview, {});
  return connections.find((connection) => connection.serverId === chat.serverId)?.status;
};
/** The apps the latest reply offers a Reconnect button for. */
const offered = async (chat: Chat) =>
  ((await chat.messages()).at(-1)?.phases ?? []).flatMap((phase) =>
    phase.kind === "mcp" && phase.reconnectServerId ? [phase.reconnectServerId] : [],
  );
/** Asks for something that takes a call to Gmail, and approves the call. Gives
 *  back all the model was told by the end. */
async function ask(chat: Chat, question = "What's my latest email?") {
  let heard = "";
  chat.model = (asked) => {
    heard = [asked.told, ...asked.results].join("\n");
    return reads(asked);
  };
  await chat.say(question);
  const [open] = await chat.openCards();
  if (open) await chat.approve(open);
  return heard;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("an app's sign-in was taken back", () => {
  test.each([
    ["as a plain answer", undefined],
    ["as an MCP error", true],
  ])("the first refused call says so everywhere, when it comes %s", async (_, isError) => {
    const chat = await gmailChat();
    gmailAnswers(EXPIRED, isError);
    const heard = await ask(chat);
    expect(await card(chat)).toBe("needs_reconnect");
    expect(await offered(chat)).toEqual([chat.serverId]);
    expect(heard).toContain("sign-in has expired");
    expect(heard).toContain("Reconnect button");
    expect((await chat.cards())[0]).toMatchObject({ decision: "approved", outcome: "unknown" });
  });

  test("loading its tools again doesn't make it look connected, and a call that works does", async () => {
    const chat = await gmailChat();
    gmailAnswers(EXPIRED);
    await ask(chat);
    const since = (await row(chat))?.authExpiredAt;
    await ask(chat, "Try again.");
    expect((await row(chat))?.authExpiredAt).toBe(since);
    expect(await card(chat)).toBe("needs_reconnect");

    gmailAnswers(WORKED);
    await ask(chat, "And now?");
    expect(await card(chat)).toBe("connected");
    expect(await offered(chat)).toEqual([]);
  });

  test("once Composio says so itself, a new question still gets the button", async () => {
    const chat = await gmailChat();
    await chat.t.run((ctx) =>
      ctx.db.patch(chat.serverId, {
        composio: { toolkit: "gmail", status: "connected", connectedAccountId: "ca_1", pinnedAccountId: "ca_1", sessionId: "trs_1" },
      }),
    );
    await chat.t.mutation(internal.connectors.webhooks.applyEvent, {
      webhookId: "evt_1",
      type: "composio.connected_account.expired",
      connectedAccountId: "ca_1",
    });
    const heard = await ask(chat);
    expect(await offered(chat)).toEqual([chat.serverId]);
    expect(heard).toContain("sign-in has");
  });
});

test("the older kind of answer, with the status only in its text, counts too", async () => {
  const chat = await gmailChat();
  gmailAnswers({ successful: false, data: {}, error: EXPIRED.data.http_error });
  await ask(chat);
  expect(await card(chat)).toBe("needs_reconnect");
  expect(await offered(chat)).toEqual([chat.serverId]);
});

test("an app that is paused while the reply runs isn't one to sign in to again", async () => {
  const chat = await gmailChat();
  const rest = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await rest(input, init);
    if (String(input).startsWith("https://backend.composio.dev/")) {
      await chat.t.run((ctx) => ctx.db.patch(chat.serverId, { enabled: false }));
    }
    return answer;
  });
  const heard = await ask(chat);
  expect(heard).toContain("disconnected, paused or changed");
  expect((await row(chat))?.authExpiredAt).toBeUndefined();
  expect(await offered(chat)).toEqual([]);
});

test("Composio turning down FES AI's own key is nobody's sign-in", async () => {
  const chat = await gmailChat();
  const rest = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).startsWith("https://backend.composio.dev/")
      ? Response.json({ error: { message: "Invalid API key" } }, { status: 401 })
      : await rest(input, init),
  );
  await ask(chat);
  expect((await row(chat))?.lastError).toBeDefined();
  expect(await card(chat)).toBe("connected");
  expect(await offered(chat)).toEqual([]);
});

test.each([
  ["a file that isn't shared with them", NOT_SHARED],
  ["a tool that is broken at the app", refused(400, "invalid token", "Bad Request")],
  ["FES AI's own calls to Composio, used up", USED_UP],
  ["used-up calls, with a 401 in the same answer", { ...USED_UP, data: { ...EXPIRED.data } }],
])("%s doesn't sign the app out", async (_, answer) => {
  for (const isError of [undefined, true]) {
    const chat = await gmailChat();
    gmailAnswers(answer, isError);
    await ask(chat, "Open the cooler plan.");
    expect((await chat.cards())[0]).toMatchObject({ decision: "approved" });
    expect(await card(chat)).toBe("connected");
    expect(await offered(chat)).toEqual([]);
    vi.unstubAllGlobals();
  }
});

test("a denied file still leaves the connection working, but does not count as an executed approval", async () => {
  const chat = await gmailChat();
  gmailAnswers(NOT_SHARED);
  await ask(chat, "Open the cooler plan.");
  expect(await card(chat)).toBe("connected");
  expect(await offered(chat)).toEqual([]);
  expect((await chat.cards())[0]).toMatchObject({ decision: "approved", outcome: "unknown" });
});
