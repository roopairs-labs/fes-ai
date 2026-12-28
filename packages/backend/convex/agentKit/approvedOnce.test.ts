import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import {
  alwaysSends,
  type Answer,
  approvedAction,
  type Asked,
  type Chat,
  DRAFT,
  email,
  gmailChat,
} from "./approvalChat.fixtures";

/* One Approve runs exactly what the card showed, once, whatever the model
   writes afterwards. On Dec 27, 2026 a model reworded the approved call: nothing
   ran, and a second card came up. */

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

const SEND = "GMAIL_SEND_EMAIL";
const WARM = email("Walk-in at 50F");
const REWORDED = email("The walk-in is warm");
const APPROVED = { tool: SEND, args: WARM };

async function asked(chat: Chat) {
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  expect(chat.calls).toEqual([]);
  return (await chat.openCards())[0]!;
}

const outcomes = async (chat: Chat) => (await chat.cards()).map(({ outcome }) => outcome ?? "open");
const lastReply = async (chat: Chat) => (await chat.messages()).findLast(({ role }) => role === "assistant")!;

describe.each([
  ["a plain chat", false],
  ["a chat with an agent", true],
])("%s: Approve runs the card's call once", (_, agent) => {
  test.each<[string, Answer, { tool: string; arguments: string } | undefined]>([
    ["changes what was approved", [REWORDED], { tool: SEND, arguments: REWORDED }],
    ["calls a different tool", [{ tool: DRAFT, args: WARM }], { tool: DRAFT, arguments: WARM }],
    ["calls nothing", "The email is out.", undefined],
    ["makes the same call again", [WARM], undefined],
  ])("when the model %s", async (_how, answer, newCard) => {
    const chat = await gmailChat({ agent });
    const card = await asked(chat);
    let heard: ReturnType<typeof approvedAction>;
    chat.model = ({ told, results }: Asked) => {
      heard ??= approvedAction(told);
      return results.length > 0 ? "Done." : answer;
    };
    await chat.approve(card);

    expect(chat.calls).toEqual([APPROVED]);
    expect(heard).toEqual({ email: WARM, result: expect.stringContaining("email sent") });
    expect(await outcomes(chat)).toEqual(newCard ? ["executed", "open"] : ["executed"]);

    // Anything else the model asked for waits for its own answer.
    const [open] = await chat.openCards();
    if (!newCard) return expect(open).toBeUndefined();
    expect(open).toMatchObject(newCard);
    await chat.as.mutation(api.agentApprovals.decideApproval, { approvalId: open!.approvalId as never, decision: "denied" });
    await chat.settled();
    expect(chat.calls).toEqual([APPROVED]);
  });
});

test("a model that writes nothing at all is asked once more, and told what came of the call", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  chat.model = () => "";
  await chat.approve(card);
  expect(chat.calls).toEqual([APPROVED]);
  expect(chat.toldAtOnce.map((told) => approvedAction(told)?.result)).toContainEqual(
    expect.stringContaining("email sent"),
  );
});

test("a call that failed is not tried again, and the model hears why", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  chat.trouble = "error";
  let heard = "";
  chat.model = ({ told, results }: Asked) => {
    heard ||= approvedAction(told)?.result ?? "";
    return results.length > 0 ? "It didn't go out." : [WARM];
  };
  await chat.approve(card);
  expect(heard).toContain("mailbox full");
  expect(chat.calls).toEqual([APPROVED]);
  expect(await outcomes(chat)).toEqual(["failed"]);
});

test("Stop while the call is out: it isn't sent again, and the reply ends as stopped", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  chat.meanwhile = async () => {
    const reply = await lastReply(chat);
    await chat.as.mutation(api.messages.updateAssistantMessage, {
      threadId: chat.threadId,
      messageId: reply._id,
      status: "stopped",
    });
  };
  await chat.approve(card);
  expect(chat.calls).toEqual([APPROVED]);
  expect((await lastReply(chat)).status).toBe("stopped");
  expect(await outcomes(chat)).not.toContain("open");
});

test("a reply that is redone after its call ran doesn't run it again", async () => {
  const chat = await gmailChat();
  await chat.approve(await asked(chat));
  chat.model = alwaysSends(WARM);
  await chat.as.mutation(api.messages.resetAssistantMessage, {
    threadId: chat.threadId,
    messageId: (await lastReply(chat))._id,
  });
  await chat.settled();
  expect(chat.calls).toEqual([APPROVED]);
  expect(await chat.openCards()).toEqual([]);
});

test("an app renamed after the card went up still gets the call", async () => {
  const chat = await gmailChat();
  const card = await asked(chat);
  await chat.as.mutation(api.mcpServers.updateServer, { id: chat.serverId, name: "Ops mail" });
  chat.model = () => "Done.";
  await chat.approve(card);
  expect(chat.calls).toEqual([APPROVED]);
  expect(await outcomes(chat)).toEqual(["executed"]);
});
