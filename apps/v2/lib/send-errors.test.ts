// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import {
  draftAfterFailedSend,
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
