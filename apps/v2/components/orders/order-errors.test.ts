// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import { loadErrorText } from "./order-errors";

/* What the screen says when Orders can't load at all: the server's reason
   when it gave one, and never the code's own words. */

test("a refusal keeps the server's words", () => {
  const refusal = new ConvexError({ code: "MODULE_DISABLED", message: "Orders is turned off for you." });
  expect(loadErrorText(refusal)).toBe("Orders is turned off for you.");
  expect(loadErrorText(new ConvexError("Workspace changed. Reopen Orders."))).toBe("Workspace changed. Reopen Orders.");
});

test("a crash says what to do, not what broke in the code", () => {
  const crash = new TypeError("Cannot read properties of undefined (reading 'length')");
  const outdated = new Error("[CONVEX Q(procurement:listOrders)] [Request ID: 1] Server Error\nArgumentValidationError");
  for (const error of [crash, outdated, "odd", null]) {
    expect(loadErrorText(error)).toBe("Orders couldn't load right now. If trying again doesn't help, refresh the page.");
  }
});
