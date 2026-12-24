// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { forgetReturnTo, readReturnTo, rememberReturnTo, safeReturnTo } from "./return-to";

const ORIGIN = "https://fes.ai";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("Google sign-in comes back to the page it left", () => {
  test("an invite link keeps its token path", () => {
    const storage = memoryStorage();
    rememberReturnTo({ pathname: "/invite/tok_abc123", search: "", hash: "" }, storage);
    expect(readReturnTo(ORIGIN, storage)).toBe("/invite/tok_abc123");
  });

  test("an order link keeps its hash payload and query", () => {
    const storage = memoryStorage();
    rememberReturnTo({ pathname: "/orders", search: "?from=chat", hash: "#order=ord_42" }, storage);
    expect(readReturnTo(ORIGIN, storage)).toBe("/orders?from=chat#order=ord_42");
    rememberReturnTo({ pathname: "/orders", search: "", hash: "#url=https%3A%2F%2Fx.com&qty=2" }, storage);
    expect(readReturnTo(ORIGIN, storage)).toBe("/orders#url=https%3A%2F%2Fx.com&qty=2");
  });

  test("forgotten after use, and home when nothing was stored", () => {
    const storage = memoryStorage();
    rememberReturnTo({ pathname: "/invite/t", search: "", hash: "" }, storage);
    forgetReturnTo(storage);
    expect(readReturnTo(ORIGIN, storage)).toBe("/");
  });

  test("a blocked sessionStorage global falls back to home", () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(() => rememberReturnTo({ pathname: "/x", search: "", hash: "" })).not.toThrow();
      expect(readReturnTo(ORIGIN)).toBe("/");
      expect(() => forgetReturnTo()).not.toThrow();
    } finally {
      if (desc) Object.defineProperty(globalThis, "sessionStorage", desc);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });

  test("storage that throws falls back to home", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => rememberReturnTo({ pathname: "/x", search: "", hash: "" }, broken)).not.toThrow();
    expect(readReturnTo(ORIGIN, broken)).toBe("/");
    expect(() => forgetReturnTo(broken)).not.toThrow();
  });
});

describe("never an open redirect", () => {
  test.each([
    "https://evil.com/invite/x",
    "//evil.com/x",
    "/\\evil.com",
    "/\t/evil.com",
    "/.//evil.com",
    "/a/..//evil.com",
    "/%2e//evil.com",
    "javascript:alert(1)",
    "evil.com",
    "",
    null,
    undefined,
  ])("%p lands home", (raw: string | null | undefined) => {
    expect(safeReturnTo(raw, ORIGIN)).toBe("/");
  });

  test("never loops back onto the callback", () => {
    expect(safeReturnTo("/sso-callback", ORIGIN)).toBe("/");
    expect(safeReturnTo("/sso-callback?x=1#y", ORIGIN)).toBe("/");
  });

  test("a stored value someone tampered with is still checked on read", () => {
    const storage = memoryStorage();
    storage.setItem("fes:auth-return-to", "//evil.com/steal");
    expect(readReturnTo(ORIGIN, storage)).toBe("/");
  });
});
