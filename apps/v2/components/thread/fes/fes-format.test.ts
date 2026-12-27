// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { mailtoHref } from "./fes-format";

describe("the mail link", () => {
  test("is the plain address for the usual ones", () => {
    expect(mailtoHref("dispatch@example.com")).toBe("mailto:dispatch@example.com");
    expect(mailtoHref("first.last-2@mail_1.example.com")).toBe("mailto:first.last-2@mail_1.example.com");
  });

  /* "?" and "#" end the address in a mailto link, and "%" starts an escape, so
     an address with one of them has to be encoded to arrive whole. */
  test.each([
    "first+walk-ins@example.com",
    "sales&service@example.com",
    "parts/labor=both@example.com",
    "o'brien@example.com",
    "who?where@example.com",
    "unit#4@example.com",
    "100%25@example.com",
    "a%40b@example.com",
    "sales,parts;labor@example.com",
    "sales@example.com?branch=2&floor=3",
    "sales@example.com#desk",
    "küche@exämple.com",
    "🔧@example.com",
  ])("%s arrives as one whole address", (address: string) => {
    const link = new URL(mailtoHref(address)!);
    expect(decodeURIComponent(link.pathname)).toBe(address);
    expect(link.search + link.hash).toBe("");
  });

  test("there is none for something that isn't an address", () => {
    for (const text of [null, undefined, "", "Not on file", "a@b", "a@example.com, b@example.com", "<a@example.com>"]) {
      expect(mailtoHref(text)).toBeNull();
    }
  });
});
