import { describe, expect, test } from "vitest";

import { parseProductItem, parseProductUrl } from "./productUrl";

describe("links that can't become an order", () => {
  test.each([
    ["a port that can't exist", "https://www.homedepot.com:99999/p/drill/317191212"],
    ["a password with no user name", "https://:secret@www.homedepot.com/p/drill/317191212"],
    ["a line break inside it", "https://www.homedepot.com/p/dr\nill/317191212"],
    ["backslashes in place of slashes", "https://www.homedepot.com\\p\\drill\\317191212"],
    ["a space in its tracking", "https://www.homedepot.com/p/drill/317191212?from=my list"],
    ["a value that isn't text", undefined as never],
    ["a Home Depot number over 12 digits", "https://www.homedepot.com/p/drill/3171912123171"],
    ["a Lowe's number under 4 digits", "https://www.lowes.com/pd/drill/100"],
    ["a Lowe's number over 12 digits", "https://www.lowes.com/pd/drill/1000580213100"],
    ["a Grainger item under 4 characters", "https://www.grainger.com/product/48X"],
    ["a Grainger item over 12 characters", "https://www.grainger.com/product/48XW3748XW374"],
    ["a product name over 200 characters", `https://www.homedepot.com/p/${"a".repeat(201)}/317191212`],
  ])("refuses %s", (_label, link) => {
    expect(parseProductUrl(link)).toBeNull();
  });
});

test("a link can run to 2,048 characters, tracking included, and no further", () => {
  const link = "https://www.homedepot.com/p/317191212?tracking=".padEnd(2048, "x");
  expect(parseProductUrl(link)).toEqual({ url: "https://www.homedepot.com/p/317191212" });
  expect(parseProductUrl(`${link}x`)).toBeNull();
});

describe("the product name read from a link", () => {
  const titleOf = (slug: string) => parseProductUrl(`https://www.homedepot.com/p/${slug}/317191212`)?.title;

  test("needs three characters and at least one letter", () => {
    expect(titleOf("AC")).toBeUndefined();
    expect(titleOf("20-30-40")).toBeUndefined();
    expect(titleOf("Fan")).toBe("Fan");
  });

  test("is cut to 120 characters without a trailing space", () => {
    expect(titleOf("a".repeat(150))).toBe("a".repeat(120));
    expect(titleOf(`${"a".repeat(119)}-${"b".repeat(30)}`)).toBe("a".repeat(119));
  });
});

test.each([
  [
    "homedepot:317191212",
    "https://www.homedepot.com/p/Hammer-Drill/317191212",
    "Http://homedepot.com/p/317191212/?tracking=1",
  ],
  ["lowes:1000580213", "https://www.lowes.com/pd/Drill-Kit/1000580213", " Www.lowes.com/pd/1000580213#reviews "],
  [
    "amazon:B07ZPKBL9V",
    "https://www.amazon.com/Air-Filter/dp/b07zpkbl9v/ref=sr_1_3",
    "https://www.amazon.com/gp/product/B07ZPKBL9V",
  ],
  [
    "grainger:48XW37",
    "https://www.grainger.com/product/DAYTON-Fan-Motor-48xw37",
    "https://www.grainger.com/product/48XW37",
  ],
])("%s is the same item however its link is written", (itemKey, ...links) => {
  expect(links.map((link) => parseProductItem(link)?.itemKey)).toEqual([itemKey, itemKey]);
});
