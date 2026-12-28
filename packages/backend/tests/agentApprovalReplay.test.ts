import { describe, expect, test } from "bun:test";

import { assistantHistoryEvents } from "../convex/inference/attachments";

/* What later turns are told about an approval card. Once the approved call
   has run (or the approval lapsed or was cancelled), the history says so, and
   it never asks the model to make the call: FES AI does that itself. */

const card = {
  kind: "approval",
  approvalId: "a1",
  server: "Work Orders",
  tool: "create_work_order",
  arguments: '{"site":"Main St"}',
};

function events(phase: Record<string, unknown>) {
  return assistantHistoryEvents({ phases: [phase as never] }).join("\n");
}

describe("approval history replay", () => {
  test("an approved call that has not run yet is made by FES AI, not by the model", () => {
    const shown = events({ ...card, decision: "approved", expiresAt: Date.now() + 60_000 });
    expect(shown).toMatch(/FES AI makes that call itself before this reply\. .* Do not make it again\./);
    expect(shown).not.toMatch(/call it again/);
  });

  test("an executed call is never replayed as 'call it again'", () => {
    const shown = events({ ...card, decision: "approved", outcome: "executed" });
    expect(shown).not.toMatch(/call it again/);
    expect(shown).toMatch(/already ran/);
  });

  test("a failed call says it failed and is not retried on its own", () => {
    const shown = events({ ...card, decision: "approved", outcome: "failed" });
    expect(shown).not.toMatch(/call it again/);
    expect(shown).toMatch(/failed/);
  });

  test("a lapsed approval says it expired", () => {
    const expired = events({ ...card, decision: "approved", expiresAt: Date.now() - 1 });
    expect(expired).not.toMatch(/call it again/);
    expect(expired).toMatch(/expired/);
    const marked = events({ ...card, decision: "approved", outcome: "expired" });
    expect(marked).not.toMatch(/call it again/);
  });

  test("a cancelled request did not run", () => {
    const shown = events({ ...card, outcome: "cancelled" });
    expect(shown).toMatch(/cancelled/);
    expect(shown).not.toMatch(/call it again/);
  });

  test("a cancelled request may be asked for again, through a new card", () => {
    const shown = events({ ...card, decision: "approved", outcome: "cancelled" });
    expect(shown).toMatch(/it did not run\. Do not run it unless the user asks for it again, which needs a new approval\./);
  });

  test("an approval that lapsed with no result saved never claims the call didn't run", () => {
    const shown = events({ ...card, decision: "approved", expiresAt: Date.now() - 1 });
    expect(shown).toMatch(/whether it ran is unknown/);
    expect(shown).not.toMatch(/did not run/);
    // Marked expired by the server, which only does that to an unused one.
    expect(events({ ...card, decision: "approved", outcome: "expired" })).toMatch(/it did not run/);
  });

  test("only the reply an approval started is told that its call runs now", () => {
    const approved = { ...card, decision: "approved", expiresAt: Date.now() + 60_000 };
    const told = (runNow: string | null) =>
      assistantHistoryEvents({ phases: [approved as never] }, { runNow }).join("\n");
    expect(told("a1")).toMatch(/FES AI makes that call itself before this reply/);
    for (const runNow of ["a2", null]) {
      expect(told(runNow)).not.toMatch(/before this reply/);
      expect(told(runNow)).toMatch(/runs only in the reply that approval started\. Do not run it in this one\./);
    }
  });
});
