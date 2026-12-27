// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { conflictRevision, editDraft, EMPTY_DRAFT, isStale, planSend } from "./status-draft";

describe("status draft", () => {
  test("a live update never moves the version a started note or choice was written against", () => {
    // Ann opens the request at version 2, picks Completed and writes a note.
    let draft = editDraft(EMPTY_DRAFT, { next: "completed" }, 2);
    draft = editDraft(draft, { note: "Tech came out" }, 2);
    // Ben cancels; Ann's panel rerenders with version 3 while she keeps typing.
    draft = editDraft(draft, { note: "Tech came out, all good" }, 3);
    expect(isStale(draft, 3)).toBe(true);
    // Her click does not send. Her note survives, her choice must be made again.
    const plan = planSend(draft, 3);
    expect(plan).toEqual({ kind: "changed", draft: { next: "", note: "Tech came out, all good", basis: 3 } });
    if (plan.kind !== "changed") throw new Error("expected a changed plan");
    // Choosing again on the version she has now seen sends against it.
    const again = editDraft(plan.draft, { next: "completed" }, 3);
    expect(planSend(again, 3)).toEqual({ kind: "send", expectedRevision: 3 });
  });

  test("with nothing written, a click acts on the version on screen", () => {
    expect(planSend(EMPTY_DRAFT, 5)).toEqual({ kind: "send", expectedRevision: 5 });
    // A draft cleared back to empty stops holding its old version.
    const cleared = editDraft(editDraft(EMPTY_DRAFT, { note: "x" }, 2), { note: "" }, 2);
    expect(isStale(cleared, 4)).toBe(false);
    expect(planSend(cleared, 4)).toEqual({ kind: "send", expectedRevision: 4 });
  });

  test("the question whether to cancel is about the version it was asked on", () => {
    const asked = editDraft(EMPTY_DRAFT, { cancelling: true }, 2);
    expect(planSend(asked, 2)).toEqual({ kind: "send", expectedRevision: 2 });
    expect(planSend(asked, 3)).toEqual({ kind: "changed", draft: { next: "", note: "", basis: 3 } });
    // Kept, it holds nothing back.
    const kept = editDraft(asked, { cancelling: false }, 3);
    expect(planSend(kept, 3)).toEqual({ kind: "send", expectedRevision: 3 });
  });

  test("a status that left and came back still reads as changed", () => {
    const draft = editDraft(EMPTY_DRAFT, { next: "cancelled" }, 2); // shows Contacted at version 2
    expect(isStale(draft, 4)).toBe(true); // Contacted again, two entries later
  });

  test("only the server's version refusals count as conflicts", () => {
    expect(conflictRevision({ data: { code: "STALE", message: "m", revision: 4 } })).toEqual({
      code: "STALE",
      revision: 4,
    });
    expect(conflictRevision({ data: { code: "RELOAD", message: "m" } })).toEqual({ code: "RELOAD" });
    expect(conflictRevision({ data: { code: "FORBIDDEN", message: "m" } })).toBeNull();
    expect(conflictRevision(new Error("network"))).toBeNull();
    expect(conflictRevision(null)).toBeNull();
  });
});
