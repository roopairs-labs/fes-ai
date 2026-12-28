// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { withProfileAttempt } from "./card-attempt";

const none = { receipt: false, key: "card_1" };
const recorded = { receipt: true, key: "card_1" };
const fromProfile = { receipt: true, key: "profile_1" };
const noProfile = { receipt: false, key: "profile_1" };

test("a request recorded under the profile's old key counts for the card", () => {
  expect(withProfileAttempt(none, fromProfile)).toEqual({ receipt: true, key: "profile_1", next: "card_1" });
});

test("the card's own request comes first", () => {
  expect(withProfileAttempt(recorded, fromProfile)).toBe(recorded);
  expect(withProfileAttempt(none, noProfile)).toBe(none);
});

test("nothing is recorded until both have answered", () => {
  expect(withProfileAttempt(none, undefined)).toBeUndefined();
  expect(withProfileAttempt(undefined, noProfile)).toBeUndefined();
});

test("a check that failed or no longer applies is not an empty history", () => {
  const failed = new Error("offline");
  expect(withProfileAttempt(none, failed)).toBe(failed);
  expect(withProfileAttempt(failed, noProfile)).toBe(failed);
  expect(withProfileAttempt(none, null)).toBeNull();
});
