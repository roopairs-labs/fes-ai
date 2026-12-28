import { expect, test } from "vitest";

import { CATALOG_CATEGORIES, categoriesOf, isKnownTag, tagId } from "./categories";
import { isOffered, signInName } from "./offered";

test("an app that Composio adds tomorrow is offered with nothing from us", () => {
  expect(isOffered({ slug: "brand_new_app", noAuth: false })).toBe(true);
});

test("an app on somebody else's account isn't, whatever sign-in it lists", () => {
  for (const slug of ["composio", "test_app", "google_maps", "googlesuper"]) {
    expect(isOffered({ slug, noAuth: false })).toBe(false);
  }
});

test("an app with no sign-in is offered only when we know it reads public information", () => {
  expect(isOffered({ slug: "hackernews", noAuth: true })).toBe(true);
  expect(isOffered({ slug: "excalidraw_mcp", noAuth: true })).toBe(false);
  expect(isOffered({ slug: "brand_new_app", noAuth: true })).toBe(false);
});

test.each([
  [["API_KEY", "OAUTH2"], "OAuth"],
  [["API_KEY"], "API key"],
  [["DCR_OAUTH"], "OAuth"],
  [["BASIC"], "Username and password"],
  [["S2S_OAUTH2"], "Client ID and secret"],
  [["SOMETHING_NEW"], undefined],
  [[], undefined],
])("%j reads %s", (working, name) => {
  expect(signInName(working, false)).toBe(name);
});

test("all 19 categories have a tag, and tags that say nothing decide nothing", () => {
  expect(CATALOG_CATEGORIES).toHaveLength(19);
  expect(categoriesOf(["model-context-protocol", "tag1"])).toEqual([]);
  expect(categoriesOf(["model-context-protocol", "accounting"])).toEqual(["Finance & Accounting"]);
  expect(categoriesOf(["constructor", "a-tag-from-tomorrow"])).toEqual([]);
  expect(isKnownTag("a-tag-from-tomorrow")).toBe(false);
  expect(tagId("Ads & Conversion")).toBe("ads-&-conversion");
});
