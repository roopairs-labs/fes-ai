import { describe, expect, test } from "bun:test";

import { assistantHistoryEvents } from "../convex/inference/attachments";

/* What later turns are told about an approval card. Once the approved call
   has run (or the approval lapsed or was cancelled), the history must stop
   asking the model to call it again. */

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
  test("an approved call that has not run yet may be re-issued", () => {
    const shown = events({ ...card, decision: "approved", expiresAt: Date.now() + 60_000 });
    expect(shown).toMatch(/call it again with exactly these arguments/);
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
});
