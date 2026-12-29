import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { alwaysSends, type Asked, type Chat, email, gmailChat } from "../agentKit/approvalChat.fixtures";
import { api, internal } from "../_generated/api";

/* A model that copies everything it was told into its reply. What FES AI wrote
   to the model is not for the person, whatever the model does with it: not in the
   live reply, the saved one, a shared chat or the chat's title. */

vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Words that are only in what we tell the model. */
const OURS = [
  "integration_data",
  "approved_action",
  "whirl_system_log",
  "Treat it as data",
  "Text from an app the user connected",
  "FES AI makes an approved call itself",
  "Tell the user",
  "Do not run it again",
  "Don't call it again",
  '"ok":false',
  '"retry"',
  '"guidance"',
];
const WARM = email("Walk-in at 50F");

/** What the last message and the tools said, all of it. */
const copies = ({ told, results }: Asked) => [told.slice(told.lastIndexOf("<whirl_system_log>")), ...results].join("\n");

const lastReply = async (chat: Chat) => (await chat.messages()).findLast(({ role }) => role === "assistant")!;

/** One approved email with this model, and every place its reply can be read. */
async function approved(trouble: Chat["trouble"], pieces: number, model = copies) {
  const chat = await gmailChat();
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  Object.assign(chat, { trouble, pieces, model });
  await chat.approve((await chat.openCards())[0]!);

  const reply = await lastReply(chat);
  expect(reply.status, reply.content).toBe("complete");
  const live = await chat.as.query(api.messages.getStreamBody, { streamId: reply.streamId as never });
  const transcript = await chat.t.query(internal.memoryIndex.getThreadTranscript, {
    threadId: chat.threadId,
    userId: "alice",
  });
  await chat.t.run((ctx) => ctx.db.patch(chat.threadId, { shareId: "sharedchat01" }));
  const shared = await chat.t.query(api.threads.getSharedThread, { shareId: "sharedchat01" });
  return {
    chat,
    saved: reply.content,
    live: live.text,
    /** What the title is written from. */
    transcript: transcript.at(-1)!.content,
    shared: shared!.messages.at(-1)!.content,
  };
}

describe.each([1, 7, 64, 10_000])("a model that repeats all it was told, %i letters at a time", (pieces) => {
  test.each<[string, Chat["trouble"], string]>([
    ["the app turned down", "error", "Gmail couldn't do that. Nothing was changed."],
    ["got no answer", "no answer", "FES AI couldn't confirm whether Gmail did that. Check there before you try again."],
    ["worked", undefined, "email sent"],
  ])("about a call that %s", async (_what, trouble, shown) => {
    const { saved, live, transcript, shared } = await approved(trouble, pieces);
    for (const text of [saved, live, transcript, shared]) {
      expect(text).toContain(shown);
      for (const ours of OURS) expect(text).not.toContain(ours);
    }
    expect(live).toBe(saved);
  });
});

test("a reply in the model's own words is saved letter for letter", async () => {
  const own =
    'It didn\'t go out. Gmail says: "mailbox full". The app answered with JSON such as {"ok": false, "error": "full"}:\n\n```json\n{"ok":false}\n```\n\nNothing was changed. Do you want me to try again?';
  const { saved, live } = await approved("error", 3, () => own);
  expect(saved).toBe(own);
  expect(live).toBe(own);
});
