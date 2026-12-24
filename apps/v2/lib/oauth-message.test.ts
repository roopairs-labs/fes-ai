// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { convexSiteOrigin, oauthMessageOrigins, readOAuthMessage } from "./oauth-message";

/* A sign-in result counts only from the app itself (the /connectors/verify
   page) or Convex's callback pages, and only as a `mcp-oauth` message. */

const APP = "https://ai.fes.directory";
const SITE = "https://happy-otter-123.convex.site";
const allowed = oauthMessageOrigins(APP, SITE);
const ok = { type: "mcp-oauth", ok: true, name: "Tracker" };

describe("readOAuthMessage", () => {
  test("a foreign origin is ignored", () => {
    expect(readOAuthMessage({ origin: "https://evil.example.com", data: ok }, allowed)).toBeNull();
    expect(readOAuthMessage({ origin: "null", data: ok }, allowed)).toBeNull();
    expect(readOAuthMessage({ origin: "http://ai.fes.directory", data: ok }, allowed)).toBeNull();
  });

  test("the app's own origin is accepted", () => {
    expect(readOAuthMessage({ origin: APP, data: ok }, allowed)).toEqual({ ok: true, error: undefined });
  });

  test("Convex's callback origin is accepted", () => {
    expect(
      readOAuthMessage(
        { origin: SITE, data: { type: "mcp-oauth", ok: false, error: "Denied" } },
        allowed,
      ),
    ).toEqual({ ok: false, error: "Denied" });
  });

  test("a malformed payload is ignored, even from an allowed origin", () => {
    for (const data of [null, undefined, "mcp-oauth", 42, {}, { type: "other", ok: true }, { ok: true }]) {
      expect(readOAuthMessage({ origin: APP, data }, allowed)).toBeNull();
    }
  });

  test("only a literal true is success, and only a string is an error", () => {
    expect(
      readOAuthMessage({ origin: APP, data: { type: "mcp-oauth", ok: "true", error: 5 } }, allowed),
    ).toEqual({ ok: false, error: undefined });
  });
});

describe("allowed origins", () => {
  test("the configured site URL wins, reduced to its origin", () => {
    expect(convexSiteOrigin("https://api.example.com/path/", "https://x.convex.cloud")).toBe(
      "https://api.example.com",
    );
  });
  test("a stock .convex.cloud URL maps to .convex.site", () => {
    expect(convexSiteOrigin(undefined, "https://happy-otter-123.convex.cloud")).toBe(SITE);
  });
  test("an unknown deployment host adds nothing", () => {
    expect(convexSiteOrigin(undefined, "https://convex.example.com")).toBeNull();
    expect(convexSiteOrigin("not a url", undefined)).toBeNull();
    expect(oauthMessageOrigins(APP, null)).toEqual([APP]);
  });
});
