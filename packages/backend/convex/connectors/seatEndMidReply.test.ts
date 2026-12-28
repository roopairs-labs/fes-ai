/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { alwaysSends, email, gmailChat, type Chat } from "../agentKit/approvalChat.fixtures";
import { activateSeat } from "../membership/guard";

/* Alice's seat ends while a reply is running or an approval is waiting, and
   she is in another company by the time the next request would go out. Her
   access is fine by then, so only the connection being gone can stop it. */

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const join = (chat: Chat, name: string, role: "owner" | "member") =>
  chat.t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { name, ownerUserId: "ann", createdAt: Date.now(), kind: "company" });
    await activateSeat(ctx, { workspaceId, userId: `ann-${name}`, email: `ann@${name}.test`, role: "owner" });
    return await activateSeat(ctx, { workspaceId, userId: "alice", email: "alice@acme.test", role });
  });

async function start() {
  const chat = await gmailChat();
  const seat = await join(chat, "acme", "member");
  /** How often Gmail was asked anything. */
  const requests: string[] = [];
  /** Runs once, right after Gmail answers this method. */
  const after: { method?: string; run?: () => Promise<unknown> } = {};
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await answer(input, init);
    if (!String(input).startsWith("https://backend.composio.dev/tool_router/")) return response;
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    requests.push(method);
    if (method === after.method) {
      after.method = undefined;
      await after.run?.();
    }
    return response;
  });
  const moveOn = async (seatId: Id<"memberships"> = seat._id) => {
    await chat.as.mutation(api.membership.members.remove, { membershipId: seatId });
    await join(chat, "beta", "member");
  };
  return { chat, requests, after, moveOn };
}

test("a running reply sends the app nothing more, and goes on without it", async () => {
  const { chat, requests, moveOn } = await start();
  chat.model = async ({ results }) => {
    if (results.length > 0) return results[0]!.includes("Gmail was disconnected, paused or changed") ? "Gmail is gone." : "Sent.";
    await moveOn();
    return [email("one")];
  };
  await chat.say("Email ops about the walk-in.");
  expect(requests).toEqual([]);
  expect(chat.sent).toEqual([]);
  expect((await chat.messages()).at(-1)).toMatchObject({ status: "complete", content: "Gmail is gone." });
});

test("a reply already talking to the app stops before its next request", async () => {
  const { chat, requests, after, moveOn } = await start();
  after.method = "initialize";
  after.run = moveOn;
  let told = "";
  chat.model = async ({ results }) => {
    if (results.length === 0) return [email("one")];
    told = results[0]!;
    return "Gmail is gone.";
  };
  await chat.say("Email ops about the walk-in.");
  expect(requests).toEqual(["initialize"]);
  expect(told).toMatch(/^Not run: Gmail was disconnected, paused or changed .* Don't tell them to approve anything\.$/);
  expect(await chat.cards()).toEqual([]);
});

test("a waiting approval can't be used any more, and its card says why", async () => {
  const { chat, requests, moveOn } = await start();
  chat.model = alwaysSends(email("one"));
  await chat.say("Email ops about the walk-in.");
  const [card] = await chat.openCards();
  await moveOn();
  requests.length = 0;
  expect(await chat.approve(card!)).toEqual({ status: "cancelled" });
  expect(await chat.cards()).toMatchObject([
    { outcome: "cancelled", reason: "Gmail was removed. Add it again on the Integrations page, then ask again." },
  ]);
  expect(requests).toEqual([]);
  expect(chat.sent).toEqual([]);
});

test("an approved action that is on its way isn't sent, and its card says so", async () => {
  const { chat, after, moveOn } = await start();
  chat.model = alwaysSends(email("one"));
  await chat.say("Email ops about the walk-in.");
  const [card] = await chat.openCards();
  // The listing opens a session first, then the call opens its own.
  after.method = "tools/list";
  after.run = async () => {
    after.method = "initialize";
    after.run = moveOn;
  };
  await chat.approve(card!);
  expect(chat.sent).toEqual([]);
  expect(await chat.cards()).toMatchObject([
    { decision: "approved", outcome: "cancelled", reason: "Gmail was removed. Add it again on the Integrations page, then ask again." },
  ]);
});
