import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import {
  alwaysSends,
  type Asked,
  type Card,
  type Chat,
  DRAFT,
  email,
  gmailChat,
  LIST,
  obeysTheRecord,
  record,
} from "./approvalChat.fixtures";

/* An action someone approved once goes out once. The model can ask for the same
   action again (the person typed "yes", another card's reply is finishing the
   list), and that must never leave a second card that sends it twice. */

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
const ICE = email("Ice machine down");
const FRYER = email("Fryer 2 is out");
const shown = (card: Card) => card.outcome ?? card.decision ?? "open";

/** One open card for the walk-in email. */
async function asked(chat: Chat) {
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  const [card] = await chat.openCards();
  return card;
}

/** The walk-in email was asked for, approved and sent. */
async function sentOnce(chat: Chat) {
  await chat.approve(await asked(chat));
  expect(chat.sent).toEqual([WARM]);
}

/** Press Approve until no card is open. Stops at nine: one of these used to go
 *  on for ever. */
async function approveEverything(chat: Chat) {
  for (let presses = 0; presses < 9; presses += 1) {
    const [next] = await chat.openCards();
    if (!next) return;
    await chat.approve(next);
  }
}

const firstApproval = (chat: Chat) => chat.t.run((ctx) => ctx.db.query("agentApprovals").first());
const changeApproval = async (chat: Chat, fields: Partial<Doc<"agentApprovals">>) => {
  const row = await firstApproval(chat);
  await chat.t.run((ctx) => ctx.db.patch(row!._id, fields));
};
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe("asking for an action again", () => {
  test('typing "yes" adds no second card, and approving what is on screen sends once', async () => {
    const chat = await gmailChat();
    await asked(chat);
    let told = "";
    let answers: string[] = [];
    let onScreen: unknown;
    chat.model = async (request) => {
      told = request.told;
      answers = request.results;
      onScreen = (await chat.messages()).at(-1)?.phases;
      return alwaysSends(WARM)(request);
    };
    await chat.say("Yes, go ahead and send it.");
    expect(record(told)[0].status).toMatch(/Do not call it again: if the user says yes .* point them to the card/);
    expect(answers[0]).toMatch(/Not run yet: .* already waiting for the user on an approval card/);
    // While the reply goes on: no card, and no spinner where the call was.
    expect(onScreen).toEqual([]);
    expect((await chat.cards()).map(shown)).toEqual(["open"]);
    await approveEverything(chat);
    expect(chat.sent).toEqual([WARM]);
  });

  test("a reply that gets no card for one action can still ask for another", async () => {
    const chat = await gmailChat();
    await asked(chat);
    const steps = [[WARM], [ICE]];
    chat.model = ({ results }: Asked) => steps[results.length] ?? "Done.";
    await chat.say("Yes, and the ice machine one too.");
    expect((await chat.openCards()).map((card) => card.arguments)).toEqual([WARM, ICE]);
  });

  test("approving one of several cards leaves the others where they are", async () => {
    const emails = [WARM, ICE, FRYER];
    const chat = await gmailChat();
    chat.model = alwaysSends(...emails);
    await chat.say("Email ops about all three.");
    // Each approved reply tries to finish the list: everything not sent yet.
    chat.model = ({ told, results }: Asked) => {
      const left = record(told).filter(({ status }) => !status.includes("already ran"));
      return results.length > 0 || left.length === 0 ? "Done." : left.map((entry) => entry.email);
    };
    const before = (await chat.cards()).map((card) => card.approvalId);
    await approveEverything(chat);
    expect([...chat.sent].sort()).toEqual([...emails].sort());
    expect((await chat.cards()).map((card) => card.approvalId)).toEqual(before);
  });

  test("an action approved while the next reply is being written gets no new card", async () => {
    const chat = await gmailChat();
    const card = await asked(chat);
    let answers: string[] = [];
    chat.model = async ({ results }: Asked) => {
      if (results.length > 0) {
        answers = [...answers, ...results];
        return "Done.";
      }
      // The person presses Approve before this reply asks again.
      if (answers.length === 0) await chat.pressApprove(card);
      return [WARM];
    };
    await chat.say("Yes, go ahead and send it.");
    expect(answers[0]).toMatch(/Not run yet: the user has already approved/);
    expect(answers[1]).toContain("email sent");
    expect((await chat.cards()).map(shown)).toEqual(["executed"]);
    expect(chat.sent).toEqual([WARM]);
  });

  test("the same action twice in one reply gets one card", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM, WARM);
    await chat.say("Email ops that the walk-in is warm.");
    const cards = await chat.cards();
    expect(cards.map(shown)).toEqual(["open"]);
    await chat.approve(cards[0]);
    expect(chat.sent).toEqual([WARM]);
  });

  test("another tool with the same details gets its own card", async () => {
    const chat = await gmailChat();
    await asked(chat);
    chat.model = alwaysSends({ tool: DRAFT, args: WARM });
    await chat.say("Make it a draft instead.");
    expect((await chat.openCards()).map((card) => card.tool)).toEqual(["GMAIL_SEND_EMAIL", DRAFT]);
  });
});

describe("a reply that an approval started", () => {
  /** What the approved reply's second call was told. */
  const secondCall = async (chat: Chat, first: string, second: string | { tool: string; args: string }) => {
    let answers: string[] = [];
    chat.model = ({ results }: Asked) => {
      answers = results;
      return [[first], [second]][results.length] ?? "Done.";
    };
    await chat.approve((await chat.openCards())[0]);
    return answers[1];
  };

  test("can't ask for its own action again once it ran", async () => {
    const chat = await gmailChat();
    await asked(chat);
    expect(await secondCall(chat, WARM, WARM)).toMatch(/Not run again/);
    expect((await chat.cards()).map(shown)).toEqual(["executed"]);
    expect(chat.sent).toEqual([WARM]);
  });

  test("can't ask for its own action again when it failed: that is for the person to decide", async () => {
    const chat = await gmailChat();
    await asked(chat);
    chat.trouble = "error";
    expect(await secondCall(chat, WARM, WARM)).toMatch(/Not run again/);
    expect((await chat.cards()).map(shown)).toEqual(["failed"]);
  });

  test("asked to send two emails once more, says the second one hasn't gone again", async () => {
    const chat = await gmailChat();
    for (const what of [WARM, ICE]) {
      chat.model = alwaysSends(what);
      await chat.say("Email ops.");
      await approveEverything(chat);
    }
    chat.model = alwaysSends(WARM);
    await chat.say("Nobody got them. Send both again.");
    expect(await secondCall(chat, WARM, ICE)).toMatch(/say it hasn't run again and that they can ask for it by itself/);
    chat.model = alwaysSends(ICE);
    await chat.say("Send the ice machine one again.");
    await approveEverything(chat);
    expect(chat.sent).toEqual([WARM, ICE, WARM, ICE]);
  });

  test("can ask again for an earlier action that failed", async () => {
    const chat = await gmailChat();
    const card = await asked(chat);
    chat.trouble = "error";
    await chat.approve(card);
    chat.model = alwaysSends(ICE);
    await chat.say("Now the ice machine one.");
    expect(await secondCall(chat, ICE, WARM)).toMatch(/Not run yet/);
    expect((await chat.openCards()).map((open) => open.arguments)).toEqual([WARM]);
  });

  test("can ask to read something again, but not to change something again", async () => {
    const reading = { tool: LIST, args: '{"label":"INBOX"}' };
    const drafting = { tool: DRAFT, args: WARM };
    const chat = await gmailChat();
    chat.model = alwaysSends(reading, drafting);
    await chat.say("Check the inbox and draft a note about the walk-in.");
    for (const card of await chat.openCards()) {
      chat.model = alwaysSends(card.tool === LIST ? reading : drafting);
      await chat.approve(card);
    }
    expect((await chat.cards()).map(shown)).toEqual(["executed", "executed"]);
    chat.model = alwaysSends(WARM);
    await chat.say("Now email ops.");
    expect(await secondCall(chat, WARM, drafting)).toMatch(/Not run again/);
    chat.model = alwaysSends(ICE);
    await chat.say("And one about the ice machine.");
    expect(await secondCall(chat, ICE, reading)).toMatch(/Not run yet/);
    expect((await chat.openCards()).map((card) => [card.tool, card.repeat])).toEqual([[LIST, true]]);
  });
});

/* The ways a chat can lose sight of a card that is still up. Asking again has
   to work, and the old card must not come back to life next to the new one. */
describe("a card that can't run any more makes way for a new one", () => {
  const agentEdited = async (chat: Chat) => {
    const agent = await chat.t.run((ctx) => ctx.db.query("agents").first());
    await chat.as.mutation(api.agents.updateAgent, {
      id: agent!._id,
      name: agent!.name,
      instructions: "Help with walk-in cooler problems. Ask before acting. Be brief.",
      tools: agent!.tools,
      skills: [],
      permissions: { mode: "ask_before_actions" },
      trigger: { kind: "chat" },
    });
  };
  /** Approved, and then the chat goes back to the card before that reply ran it. */
  const rolledBack = async (chat: Chat, card: Card) => {
    const [, asking] = await chat.messages();
    chat.model = async () => {
      await chat.as.mutation(api.threads.rollbackToMessage, {
        threadId: chat.threadId,
        messageId: asking._id,
      });
      return "Never mind.";
    };
    await chat.approve(card);
    expect((await chat.cards()).map(shown)).toEqual(["cancelled"]);
  };

  test.each<[string, (chat: Chat, card: Card) => Promise<unknown>, RegExp]>([
    ["the app was reconnected", (chat) => chat.reconnect(), /can't run it any more\. .*"Gmail was reconnected/],
    [
      "it is over a day old",
      (chat) => changeApproval(chat, { createdAt: Date.now() - DAY - MINUTE }),
      /can't run it any more\. .*"It expired\./,
    ],
    ["its agent was edited", agentEdited, /can't run it any more\. .*"This agent has changed/],
    ["the chat was rolled back while its reply was being written", rolledBack, /was cancelled and it did not run/],
  ])("%s", async (_, change, toldTheModel) => {
    const chat = await gmailChat({ agent: true });
    const old = await asked(chat);
    await change(chat, old);
    let told = "";
    chat.model = (request) => {
      told ||= request.told;
      return alwaysSends(WARM)(request);
    };
    await chat.say("Yes, go ahead and send it.");
    expect(record(told)[0].status).toMatch(toldTheModel);
    const [closed, card] = await chat.cards();
    expect([shown(closed), shown(card)]).toEqual(["cancelled", "open"]);
    expect(card.repeat).toBeUndefined();
    await expect(chat.pressApprove(closed)).rejects.toThrow();
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("an approval that waited too long behind another reply", async () => {
    const chat = await gmailChat();
    const card = await asked(chat);
    chat.model = async (request) => {
      if (request.results.length === 0) {
        await chat.pressApprove(card);
        await changeApproval(chat, { decidedAt: Date.now() - 31 * MINUTE });
      }
      return alwaysSends(WARM)(request);
    };
    await chat.say("Yes, go ahead and send it.");
    expect((await chat.cards()).map(shown)).toEqual(["cancelled", "open"]);
    chat.model = alwaysSends(WARM);
    await approveEverything(chat);
    expect(chat.sent).toEqual([WARM]);
  });

  test("the app is renamed and gets its old name back while the approval waits", async () => {
    const chat = await gmailChat({ agent: true });
    const card = await asked(chat);
    const rename = (name: string) => chat.as.mutation(api.mcpServers.updateServer, { id: chat.serverId, name });
    let steps = 0;
    chat.model = async (request) => {
      steps += 1;
      if (steps === 1) {
        await chat.pressApprove(card);
        await rename("Ops mail");
      }
      if (steps === 2) {
        await rename("Gmail");
        await chat.pressApprove((await chat.openCards())[0]);
      }
      return alwaysSends(WARM)(request);
    };
    await chat.say("Yes, go ahead and send it.");
    expect((await chat.cards()).map(shown)).toEqual(["cancelled", "executed"]);
    expect((await chat.cards())[0].reason).toBe("A newer card took its place.");
    expect(chat.sent).toEqual([WARM]);
  });
});

/* Chats from before this rule can hold two cards for one email. */
describe("two cards for one action", () => {
  async function twoCards(chat: Chat) {
    await asked(chat);
    await chat.t.run(async (ctx) => {
      const row = (await ctx.db.query("agentApprovals").first())!;
      const { _id, _creationTime, ...copy } = row;
      const twin = await ctx.db.insert("agentApprovals", { ...copy, createdAt: Date.now() });
      const reply = (await ctx.db.get(row.assistantId))!;
      const card = reply.phases!.find((phase) => phase.kind === "approval")!;
      await ctx.db.patch(reply._id, { phases: [...reply.phases!, { ...card, approvalId: twin } as never] });
    });
    return await chat.openCards();
  }

  test("approving one closes the other", async () => {
    const chat = await gmailChat();
    const [first, twin] = await twoCards(chat);
    await chat.approve(twin);
    expect((await chat.cards()).map(shown)).toEqual(["cancelled", "executed"]);
    expect((await chat.cards())[0].reason).toBe("You already approved this on another card.");
    await expect(chat.pressApprove(first)).rejects.toThrow(/cancelled/);
    expect(chat.sent).toEqual([WARM]);
  });

  test("when one was sent before the update, the other can't send it again", async () => {
    const chat = await gmailChat();
    const [, twin] = await twoCards(chat);
    await changeApproval(chat, { status: "used", outcome: "executed", usedAt: Date.now() - MINUTE });
    expect(await chat.approve(twin)).toEqual({ status: "cancelled" });
    expect((await chat.cards())[1]).toMatchObject({
      outcome: "cancelled",
      reason: "You already approved this on another card.",
    });
    expect(chat.sent).toEqual([]);
  });

  test("when one was sent before the update, asking again gets a card that can go out", async () => {
    const chat = await gmailChat();
    await twoCards(chat);
    await changeApproval(chat, { status: "used", outcome: "executed", usedAt: Date.now() - MINUTE });
    let told = "";
    chat.model = (request) => {
      told ||= request.told;
      return alwaysSends(WARM)(request);
    };
    await chat.say("Send it once more.");
    expect(record(told).at(-1)?.status).toMatch(/can't run it any more/);
    const card = (await chat.cards()).at(-1)!;
    expect([shown(card), card.repeat]).toEqual(["open", true]);
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("when both were approved before the update, one runs", async () => {
    const chat = await gmailChat();
    await twoCards(chat);
    await chat.t.run(async (ctx) => {
      for (const row of await ctx.db.query("agentApprovals").collect()) {
        await ctx.db.patch(row._id, { status: "approved", decidedAt: Date.now(), continuation: "queued" });
      }
    });
    chat.model = alwaysSends(WARM);
    await chat.t.mutation(internal.messageQueue.drain, { threadId: chat.threadId });
    await chat.settled();
    expect((await chat.cards()).map(shown).sort()).toEqual(["cancelled", "executed"]);
    expect(chat.sent).toEqual([WARM]);
  });
});

/* What can happen to a chat between an email going out and being asked for
   again. None of it may make the chat forget the first send. */
describe("an email that already went out", () => {
  // The model still finds it by "Gmail": names match in any case.
  const renamed = (chat: Chat) =>
    chat.as.mutation(api.mcpServers.updateServer, { id: chat.serverId, name: "GMAIL" });
  const removedAndAddedAgain = (chat: Chat) =>
    chat.t.run(async (ctx) => {
      const { _id, _creationTime, ...app } = (await ctx.db.get(chat.serverId))!;
      await ctx.db.delete(_id);
      await ctx.db.insert("mcpServers", app);
    });
  const aDayLater = (chat: Chat) =>
    chat.t.mutation(internal.agentApprovals.pruneExpiredApprovals, { now: Date.now() + 2 * DAY });
  const rolledBack = async (chat: Chat) => {
    const [, greeting] = await chat.messages();
    await chat.as.mutation(api.threads.rollbackToMessage, { threadId: chat.threadId, messageId: greeting._id });
  };
  const branched = async (chat: Chat) => {
    const messageId = (await chat.messages()).at(-1)!._id;
    const branch = await chat.as.mutation(api.threads.branchThread, { threadId: chat.threadId, messageId });
    chat.threadId = branch.threadId;
  };
  const later = [
    ["right away", async () => {}],
    ["after the app was reconnected", (chat: Chat) => chat.reconnect()],
    ["after the app was renamed", renamed],
    ["after the app was removed and added again", removedAndAddedAgain],
    ["a day later", aDayLater],
    ["after the chat was rolled back to before it", rolledBack],
    ["in a branch of the chat", branched],
  ] as const;

  test.each(later)("asked for again %s: the card warns, and it can go out again", async (_, change) => {
    const chat = await gmailChat();
    await chat.say("Morning.");
    const first = await asked(chat);
    expect(first.repeat).toBeUndefined();
    await chat.approve(first);
    await change(chat);
    await chat.say("Send it once more.");
    const [again] = await chat.openCards();
    expect(again.repeat).toBe(true);
    await chat.approve(again);
    expect(chat.sent).toEqual([WARM, WARM]);
  });

  test.each(later)("%s, another card's reply can't offer it again", async (_, change) => {
    const chat = await gmailChat();
    await chat.say("Morning.");
    await sentOnce(chat);
    await change(chat);
    chat.model = alwaysSends(ICE);
    await chat.say("Now the ice machine one.");
    // From here every reply tries to finish the whole list.
    chat.model = alwaysSends(ICE, WARM);
    await approveEverything(chat);
    expect(chat.sent).toEqual([WARM, ICE]);
  });

  test.each([
    ["after the app was reconnected", (chat: Chat) => chat.reconnect()],
    ["a day later", aDayLater],
  ] as const)("its answer never came back: the card for a second try %s warns", async (_, change) => {
    const chat = await gmailChat();
    const card = await asked(chat);
    chat.trouble = "no answer";
    await chat.approve(card);
    expect((await chat.cards()).map(shown)).toEqual(["unknown"]);
    await change(chat);
    await chat.say("Try again.");
    expect((await chat.openCards()).map((open) => open.repeat)).toEqual([true]);
  });

  test("how it went was never saved: the card for a second try a day later warns", async () => {
    const chat = await gmailChat();
    await sentOnce(chat);
    // The reply broke off between sending it and saving that it went out.
    await changeApproval(chat, { outcome: undefined });
    await chat.t.run(async (ctx) => {
      const { assistantId } = (await ctx.db.query("agentApprovals").first())!;
      const phases = (await ctx.db.get(assistantId))!.phases!.map((phase) =>
        phase.kind === "approval" ? { ...phase, outcome: undefined, expiresAt: Date.now() - MINUTE } : phase,
      );
      await ctx.db.patch(assistantId, { phases });
    });
    await aDayLater(chat);
    await chat.say("Send it once more.");
    expect((await chat.openCards()).map((open) => open.repeat)).toEqual([true]);
  });

  test("the chat was rolled back while it went out: the card for a second try warns", async () => {
    const chat = await gmailChat();
    await chat.say("Morning.");
    const card = await asked(chat);
    chat.meanwhile = () => rolledBack(chat);
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
    await chat.say("Send it if it didn't go out.");
    expect((await chat.openCards()).map((open) => open.repeat)).toEqual([true]);
  });

  test("one that failed, or a different one, comes with no warning", async () => {
    const chat = await gmailChat();
    const card = await asked(chat);
    chat.trouble = "error";
    await chat.approve(card);
    expect((await chat.cards()).map(shown)).toEqual(["failed"]);
    chat.model = alwaysSends(WARM);
    await chat.say("Try again.");
    await approveEverything(chat);
    chat.model = alwaysSends(ICE);
    await chat.say("Now the ice machine one.");
    expect((await chat.cards()).map((shownCard) => shownCard.repeat)).toEqual([undefined, undefined, undefined]);
    expect(chat.sent).toEqual([WARM]);
  });
});

describe("what stays possible", () => {
  test("a card whose reply was redone doesn't stop the new one", async () => {
    const chat = await gmailChat();
    const old = await asked(chat);
    const { assistantId } = (await firstApproval(chat))!;
    await chat.as.mutation(api.messages.resetAssistantMessage, {
      threadId: chat.threadId,
      messageId: assistantId,
    });
    await chat.settled();
    const [card] = await chat.openCards();
    expect(card.approvalId).not.toBe(old.approvalId);
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("a different email gets its own card, and both can be sent", async () => {
    const chat = await gmailChat();
    await asked(chat);
    const fixed = email("Walk-in is fixed");
    chat.model = alwaysSends(fixed);
    await chat.say("Also write one that says it's fixed.");
    const cards = await chat.openCards();
    expect(cards.map((card) => card.arguments)).toEqual([WARM, fixed]);
    chat.model = obeysTheRecord;
    for (const card of cards) await chat.approve(card);
    expect(chat.sent).toEqual([WARM, fixed]);
  });
});
