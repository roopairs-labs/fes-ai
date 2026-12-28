import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { alwaysSends, type Asked, type Chat, email, gmailChat, LIST } from "./approvalChat.fixtures";

/* The card and the line after it are in plain words. The model still has to be
   told the exact call, and only that call may run. */

vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const WARM = email("Walk-in at 50F");
const INSTRUCTION = 'Approved. Go ahead and run "GMAIL_SEND_EMAIL" on Gmail.';
const LINE = "Approved: Send an email from Gmail.";

type Shown = { id: string; role: string; content: string };
const shown = async (chat: Chat) =>
  ((await chat.as.query(api.messages.listForThread, { threadId: chat.threadId })) as Shown[]).filter(
    ({ role }) => role === "user",
  );

async function asked(chat: Chat) {
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  return (await chat.openCards())[0]!;
}

test("the chat says it plainly, the model reads the exact call, and that call runs once", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  expect(card).toMatchObject({ actions: ["Send an email from Gmail"], wording: ["ours"], arguments: WARM });

  const heard: string[] = [];
  chat.model = ({ told, results }: Asked) => {
    heard.push(told);
    return results.length > 0 ? "Sent." : [WARM];
  };
  await chat.approve(card);

  expect(heard[0]).toContain(INSTRUCTION);
  expect(heard[0]).not.toContain(LINE);
  expect(chat.sent).toEqual([WARM]);
  expect((await shown(chat)).at(-1)?.content).toBe(LINE);
});

test("a model that changes the approved email sends nothing", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  chat.model = alwaysSends(email("Something else"));
  await chat.approve(card);
  expect(chat.sent).toEqual([]);
});

test("Deny sends nothing and writes no line", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  await chat.as.mutation(api.agentApprovals.decideApproval, { approvalId: card.approvalId as never, decision: "denied" });
  await chat.settled();
  expect(chat.sent).toEqual([]);
  expect(await shown(chat)).toHaveLength(1);
});

test("the card says whose account it is, when we know", async () => {
  const chat = await gmailChat();
  await chat.t.run((ctx) =>
    ctx.db.patch(chat.serverId, {
      composio: { toolkit: "gmail", status: "connected", accountName: "dana@example.com" },
    }),
  );
  chat.model = alwaysSends({ tool: LIST, args: "{}" });
  await chat.say("What's new in my inbox?");
  expect((await chat.openCards())[0]).toMatchObject({
    actions: ["Read your latest emails in Gmail"],
    account: "dana@example.com",
    wording: ["reads"],
  });
});

describe("a chat saved with the old line", () => {
  async function oldChat() {
    const chat = await gmailChat();
    await chat.approve(await asked(chat));
    const line = (await chat.messages()).findLast(({ role }) => role === "user")!;
    await chat.t.run((ctx) => ctx.db.patch(line._id, { content: INSTRUCTION }));
    return { chat, line };
  }

  test("reads plainly in the chat, a shared chat and search, and stays as it was saved", async () => {
    const { chat, line } = await oldChat();
    const plain = "Approved: Send email with Gmail.";
    expect((await shown(chat)).at(-1)?.content).toBe(plain);

    const { shareId } = await chat.as.mutation(api.threads.shareThread, { threadId: chat.threadId });
    const page = await chat.t.query(api.threads.getSharedThread, { shareId });
    expect(JSON.stringify(page)).toContain(plain);
    expect(JSON.stringify(page)).not.toContain("GMAIL_SEND_EMAIL");

    const found = await chat.as.query(api.historySearch.deepSearch, { query: "Gmail" });
    expect(JSON.stringify(found)).toContain(plain);
    expect(JSON.stringify(found)).not.toContain("GMAIL_SEND_EMAIL");

    expect((await chat.t.run((ctx) => ctx.db.get(line._id)))?.content).toBe(INSTRUCTION);
  });

  test("the model still reads the exact call", async () => {
    const { chat } = await oldChat();
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return "It went out.";
    };
    await chat.say("Did that go out?");
    expect(told).toContain(INSTRUCTION);
  });
});
