import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import {
  alwaysSends,
  type Asked,
  type Card,
  email,
  gmailChat,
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
const shown = (card: Card) => card.outcome ?? card.decision ?? "open";

describe("asking for an action again", () => {
  test('typing "yes" adds no second card, and approving what is on screen sends once', async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    let told = "";
    let answers: string[] = [];
    chat.model = (asked) => {
      told = asked.told;
      answers = asked.results;
      return alwaysSends(WARM)(asked);
    };
    await chat.say("Yes, go ahead and send it.");
    expect(record(told)[0].status).toMatch(/Do not call it again: if the user says yes .* point them to the card/);
    expect(answers[0]).toMatch(/Not run yet: .* already waiting for the user on an approval card/);
    expect((await chat.cards()).map(shown)).toEqual(["open"]);
    for (const card of await chat.openCards()) await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("approving one of several cards leaves the others where they are", async () => {
    const emails = ["Walk-in at 50F", "Ice machine down", "Fryer 2 is out"].map(email);
    const chat = await gmailChat();
    chat.model = alwaysSends(...emails);
    await chat.say("Email ops about all three.");
    // Each approved reply tries to finish the list: everything not sent yet.
    chat.model = ({ told, results }: Asked) => {
      const left = record(told).filter(({ status }) => !status.includes("already ran"));
      return results.length > 0 || left.length === 0 ? "Done." : left.map((entry) => entry.email);
    };
    const before = (await chat.cards()).map((card) => card.approvalId);
    for (let presses = 0; presses < 9; presses += 1) {
      const [next] = await chat.openCards();
      if (!next) break;
      await chat.approve(next);
    }
    expect([...chat.sent].sort()).toEqual([...emails].sort());
    expect((await chat.cards()).map((card) => card.approvalId)).toEqual(before);
  });

  test("an action approved while the next reply is being written gets no new card", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    const [card] = await chat.openCards();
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

  test("a reply that just ran the action can't ask for it again", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    let last: string[] = [];
    chat.model = ({ results }: Asked) => {
      last = results;
      return results.length < 2 ? [WARM] : "Done.";
    };
    const [card] = await chat.openCards();
    await chat.approve(card);
    expect(last[1]).toMatch(/Not run again/);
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

  test("two cards for one action, from before this rule: approving one closes the other", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    await chat.t.run(async (ctx) => {
      const row = (await ctx.db.query("agentApprovals").first())!;
      const { _id, _creationTime, ...copy } = row;
      const twin = await ctx.db.insert("agentApprovals", copy);
      const reply = (await ctx.db.get(row.assistantId))!;
      const card = reply.phases!.find((phase) => phase.kind === "approval")!;
      await ctx.db.patch(reply._id, { phases: [...reply.phases!, { ...card, approvalId: twin } as never] });
    });
    const [first, twin] = await chat.openCards();
    await chat.approve(twin);
    expect((await chat.cards()).map(shown)).toEqual(["cancelled", "executed"]);
    expect((await chat.cards())[0].reason).toBe("You approved this on another card.");
    await expect(chat.pressApprove(first)).rejects.toThrow(/cancelled/);
    expect(chat.sent).toEqual([WARM]);
  });
});

describe("what stays possible", () => {
  test("a card whose reply was redone doesn't stop the new one", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    const [old] = await chat.cards();
    const { assistantId } = (await chat.t.run((ctx) => ctx.db.query("agentApprovals").first()))!;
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
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    const fixed = email("Walk-in is fixed");
    chat.model = alwaysSends(fixed);
    await chat.say("Also write one that says it's fixed.");
    const cards = await chat.openCards();
    expect(cards.map((card) => card.arguments)).toEqual([WARM, fixed]);
    chat.model = obeysTheRecord;
    for (const card of cards) await chat.approve(card);
    expect(chat.sent).toEqual([WARM, fixed]);
  });

  test("sending the same email again on purpose works, and its card says it was approved before", async () => {
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Email ops that the walk-in is warm.");
    const [first] = await chat.openCards();
    expect(first.repeat).toBeUndefined();
    await chat.approve(first);
    await chat.say("Send it once more.");
    const [again] = await chat.openCards();
    expect(again.repeat).toBe(true);
    await chat.approve(again);
    expect(chat.sent).toEqual([WARM, WARM]);
  });
});
