// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import { failureOf, isEmailTaken } from "./bits";

const setOnline = (value: boolean | undefined) =>
  Object.defineProperty(navigator, "onLine", { value, configurable: true });

afterEach(() => setOnline(undefined));

test("with no connection a call failed, though Clerk reports no error", () => {
  setOnline(false);
  expect(failureOf(null)).toBe("You're offline. Check your connection and try again.");
});

test("otherwise it is Clerk's own words, or nothing when the call went through", () => {
  setOnline(true);
  expect(failureOf(null)).toBeNull();
  expect(failureOf({ longMessage: "Incorrect code" })).toBe("Incorrect code");
  expect(failureOf({})).toBe("Something went wrong. Try again.");
});

test("an address is taken only when Clerk says so; an accepted one has no error at all", () => {
  class ClerkRefusal extends Error {
    static kind = "ClerkAPIResponseError";
    constructor(readonly errors: { code: string }[]) {
      super();
    }
  }
  expect(isEmailTaken(null)).toBe(false);
  expect(isEmailTaken(new Error("Failed to fetch"))).toBe(false);
  expect(isEmailTaken(new ClerkRefusal([{ code: "form_password_pwned" }]))).toBe(false);
  expect(isEmailTaken(new ClerkRefusal([{ code: "form_identifier_exists" }]))).toBe(true);
});
