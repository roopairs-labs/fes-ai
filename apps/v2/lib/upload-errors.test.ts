// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import { uploadErrorMessage } from "./upload-errors";

describe("uploadErrorMessage", () => {
  test("a file uploaded before deploy (stale tab) shows the server's message", () => {
    const error = new ConvexError({
      code: "UPLOAD_NOT_AVAILABLE",
      message: "That file isn't available. Attach it again.",
    });
    expect(uploadErrorMessage(error)).toBe("That file isn't available. Attach it again.");
  });

  test("an expired draft upload shows the server's message", () => {
    const error = new ConvexError({ code: "UPLOAD_EXPIRED", message: "Remove it and attach the file again." });
    expect(uploadErrorMessage(error)).toBe("Remove it and attach the file again.");
  });

  test("other errors fall back to the caller's generic toast", () => {
    expect(uploadErrorMessage(new ConvexError({ code: "NOT_A_MEMBER", message: "No access." }))).toBeNull();
    expect(uploadErrorMessage(new ConvexError("plain string"))).toBeNull();
    expect(uploadErrorMessage(new ConvexError({ code: "UPLOAD_NOT_AVAILABLE" }))).toBeNull();
    expect(uploadErrorMessage(new Error("network"))).toBeNull();
    expect(uploadErrorMessage(undefined)).toBeNull();
  });
});
