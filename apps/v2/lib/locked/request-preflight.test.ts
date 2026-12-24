// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { LOCKED_REQUEST_TOO_LARGE_MESSAGE, MAX_LOCKED_REQUEST_BYTES } from "@whirl/backend/convex/uploads/limits";

import { lockedTurnRequestRejection, lockedWireMessages } from "./use-locked-thread";

/* The tab's check on a locked turn's request (send before sealing, and
   every run in drive) measures the JSON stream.ts posts, never less. */

const base = { threadId: "j57abcdefghijklmnopqrstuvwxyz012", model: "Fast", thinking: false };
/** The JSON stream.ts would post for these ids. */
const posted = (assistantId: string, attemptId: string | null, content: string) =>
  JSON.stringify({
    ...base,
    assistantId,
    model: base.model,
    thinking: base.thinking,
    messages: [{ role: "user", content }],
    ...(attemptId ? { attemptId } : {}),
  });

describe("locked request preflight", () => {
  test("refuses exactly where the posted JSON passes the cap, with real ids", () => {
    const assistantId = "k17abcdefghijklmnopqrstuvwxyz0123";
    const attemptId = "0b8f9f0e-1111-4222-8333-944445555666";
    const room = MAX_LOCKED_REQUEST_BYTES - posted(assistantId, attemptId, "").length;
    const fits = { ...base, assistantId, attemptId, messages: [{ role: "user" as const, content: "a".repeat(room) }] };
    expect(lockedTurnRequestRejection(fits)).toBeNull();
    const over = { ...fits, messages: [{ role: "user" as const, content: "a".repeat(room + 1) }] };
    expect(lockedTurnRequestRejection(over)).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
  });

  test("without a reply id yet, the estimate is never below a real one", () => {
    const real = posted("k17abcdefghijklmnopqrstuvwxyz0123", "0b8f9f0e-1111-4222-8333-944445555666", "");
    const room = MAX_LOCKED_REQUEST_BYTES - real.length;
    // Fits with the real ids, but a send (no ids yet) refuses it: the
    // placeholder is longer than any Convex id.
    const messages = [{ role: "user" as const, content: "a".repeat(room) }];
    expect(lockedTurnRequestRejection({ ...base, messages, assistantId: "k17abcdefghijklmnopqrstuvwxyz0123", attemptId: "0b8f9f0e-1111-4222-8333-944445555666" })).toBeNull();
    expect(lockedTurnRequestRejection({ ...base, messages })).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
  });

  test("a legacy run with no attempt id is measured without one", () => {
    const assistantId = "k17abcdefghijklmnopqrstuvwxyz0123";
    const room = MAX_LOCKED_REQUEST_BYTES - posted(assistantId, null, "").length;
    const messages = [{ role: "user" as const, content: "a".repeat(room) }];
    expect(lockedTurnRequestRejection({ ...base, messages, assistantId, attemptId: null })).toBeNull();
  });

  test("the wire carries this turn's images on its last message, as the stream sends them", () => {
    const wire = lockedWireMessages(
      [
        { id: "1", role: "user", content: "hi", createdAt: 1 },
        { id: "2", role: "assistant", content: "", createdAt: 2 },
        { id: "3", role: "user", content: "this part?", createdAt: 3 },
      ],
      ["data:image/png;base64,AAAA"],
    );
    expect(wire).toEqual([
      { role: "user", content: "hi" },
      { role: "user", content: "this part?", images: ["data:image/png;base64,AAAA"] },
    ]);
  });
});
