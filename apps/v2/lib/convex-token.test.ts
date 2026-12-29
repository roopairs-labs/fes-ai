// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { convexTokenOptions } from "./convex-token";

test("asks for the session's own token once Clerk makes it for Convex, and for the template before that", () => {
  expect(convexTokenOptions("convex")).toEqual({});
  expect(convexTokenOptions("other")).toEqual({ template: "convex" });
  expect(convexTokenOptions(undefined)).toEqual({ template: "convex" });
});
