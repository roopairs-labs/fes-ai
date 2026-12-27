// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import { failureOf, isEmailTaken, isSignedInAlready } from "./bits";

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

test("a taken address and a sign-in from another tab count only when Clerk says so", () => {
  class ClerkRefusal extends Error {
    static kind = "ClerkAPIResponseError";
    errors: { code: string }[];
    constructor(code: string) {
      super();
      this.errors = [{ code }];
    }
  }
  /* An accepted call has no error at all. */
  for (const error of [null, new Error("Failed to fetch"), new ClerkRefusal("form_password_pwned")]) {
    expect(isEmailTaken(error)).toBe(false);
    expect(isSignedInAlready(error)).toBe(false);
  }
  expect(isEmailTaken(new ClerkRefusal("form_identifier_exists"))).toBe(true);
  expect(isSignedInAlready(new ClerkRefusal("session_exists"))).toBe(true);
});

test("a request that never got through is said plainly, not in Clerk's words", () => {
  setOnline(true);
  const error = new Error(
    'ClerkJS: Network error at "https://clerk.example.com/v1/client/sign_ins" - TypeError: Failed to fetch. Please try again.',
  );
  expect(failureOf(error)).toBe("Couldn't connect. Check your connection and try again.");
});

test("Clerk's words for developers are left out", () => {
  setOnline(true);
  const error = new Error('Clerk: Email code factor not found\n\n(code="factor_not_found")\n\n');
  expect(failureOf(error)).toBe("Something went wrong. Try again.");
  expect(failureOf(error, "Couldn't send a code. Try again.")).toBe("Couldn't send a code. Try again.");
});
