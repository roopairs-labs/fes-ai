// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";
import { EDIT_TOO_LONG_ERROR } from "@whirl/backend/convex/messageLimits";

import {
  draftAfterFailedSend,
  lockedDraftAfterFailedSend,
  GENERIC_EDIT_FAILURE,
  GENERIC_SEND_FAILURE,
  sendFailureMessage,
} from "./send-errors";

describe("send failures", () => {
  test("a deliberate server refusal is shown in its own words", () => {
    expect(
      sendFailureMessage(
        new ConvexError("This message is too long to send. Attach it as a file instead."),
      ),
    ).toBe("This message is too long to send. Attach it as a file instead.");
  });

  test("a refused edit says why in the server's words, else the edit's own retry line", () => {
    expect(sendFailureMessage(new ConvexError(EDIT_TOO_LONG_ERROR), GENERIC_EDIT_FAILURE)).toBe(EDIT_TOO_LONG_ERROR);
    expect(sendFailureMessage(new Error("offline"), GENERIC_EDIT_FAILURE)).toBe(GENERIC_EDIT_FAILURE);
  });

  test("anything else gets the generic retry line", () => {
    expect(sendFailureMessage(new Error("Value is too large"))).toBe(GENERIC_SEND_FAILURE);
    expect(sendFailureMessage(new ConvexError({ code: "X" }))).toBe(GENERIC_SEND_FAILURE);
    expect(sendFailureMessage(new ConvexError("  "))).toBe(GENERIC_SEND_FAILURE);
    expect(sendFailureMessage(undefined)).toBe(GENERIC_SEND_FAILURE);
  });

  test("a failed locked send puts the text back unless something new was typed", () => {
    expect(draftAfterFailedSend("", "check the fryer")).toBe("check the fryer");
    expect(draftAfterFailedSend("new draft", "check the fryer")).toBe("new draft");
  });
});

describe("a failed locked send's text never lands in another chat", () => {
  const from = { threadId: "locked-a", userId: "user_1" };
  const restore = (
    now: { threadId: string | null; userId: string | null },
    stillUnlocked = true,
    current = "",
  ) => lockedDraftAfterFailedSend({ current, sent: "secret prompt", from, now, stillUnlocked });

  test("same chat, same user, still unlocked: it comes back", () => {
    expect(restore({ threadId: "locked-a", userId: "user_1" })).toBe("secret prompt");
  });

  test("the user typed something new meanwhile: that stays", () => {
    expect(restore({ threadId: "locked-a", userId: "user_1" }, true, "new")).toBe("new");
  });

  test("moved to another chat (its composer is empty): dropped", () => {
    expect(restore({ threadId: "plain-b", userId: "user_1" })).toBeNull();
  });

  test("moved home (no chat): dropped", () => {
    expect(restore({ threadId: null, userId: "user_1" })).toBeNull();
  });

  test("a different user is signed in: dropped", () => {
    expect(restore({ threadId: "locked-a", userId: "user_2" })).toBeNull();
    expect(restore({ threadId: "locked-a", userId: null })).toBeNull();
  });

  test("the chat was locked again in this tab: dropped", () => {
    expect(restore({ threadId: "locked-a", userId: "user_1" }, false)).toBeNull();
  });
});
