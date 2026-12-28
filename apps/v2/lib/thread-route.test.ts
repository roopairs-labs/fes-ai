// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { mayOpenSentThread, threadRouteState } from "./thread-route";

describe("a late new-chat send opens the chat only where it started", () => {
  test("still on home: it opens", () => {
    expect(mayOpenSentThread("/", "/")).toBe(true);
  });

  test("moved into locked chat B meanwhile: it stays in the sidebar", () => {
    expect(mayOpenSentThread("/", "/thread/locked-b")).toBe(false);
  });

  test("moved to Settings meanwhile: it stays in the sidebar", () => {
    expect(mayOpenSentThread("/", "/settings/general")).toBe(false);
  });

  test("no captured page (outside a browser): never navigates", () => {
    expect(mayOpenSentThread(null, null)).toBe(false);
  });
});

describe("a chat that isn't there", () => {
  test("is missing at its address, and where the address isn't known", () => {
    expect(threadRouteState("chat", false, "/thread/chat")).toBe("missing");
    expect(threadRouteState("chat", false)).toBe("missing");
  });

  test("isn't missed once the address has moved on, before the page has", () => {
    expect(threadRouteState("chat", false, "/")).toBe("loading");
    expect(threadRouteState("chat", true, "/")).toBe("found");
  });
});
