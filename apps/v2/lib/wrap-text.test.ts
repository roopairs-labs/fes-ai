// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { wrapText } from "./wrap-text";

/** Every letter is one wide here, so `room` is a number of letters. */
const wrap = (text: string, room: number) => wrapText(text, room, (part) => part.length);

test("text that fits stays on one line", () => {
  expect(wrap("Repairs by trade", 16)).toEqual(["Repairs by trade"]);
});

test("longer text breaks between words", () => {
  expect(wrap("US dollars, parts and labor", 12)).toEqual(["US dollars,", "parts and", "labor"]);
});

test("a word too long for a line, like a web address, breaks inside itself", () => {
  expect(wrap("From https://example.com/costs in June", 12)).toEqual([
    "From",
    "https://exam",
    "ple.com/cost",
    "s in June",
  ]);
});
