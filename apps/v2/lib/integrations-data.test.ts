// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, test } from "bun:test";

import { openAuthPopup, takeWholeTabSignIn } from "./integrations-data";

/* The sign-in window, against the little of a browser it touches. */

const APP = "https://fes.test/integrations";
const VENDOR = "https://vendor.test/authorize";

const newPopup = () => ({
  closed: false,
  location: { href: "about:blank" },
  document: { title: "", body: { textContent: "", style: { cssText: "" } } },
  close() {
    this.closed = true;
  },
});

const page = globalThis as {
  window?: unknown;
  getComputedStyle?: unknown;
  sessionStorage?: unknown;
};
const real = {
  window: page.window,
  getComputedStyle: page.getComputedStyle,
  sessionStorage: page.sessionStorage,
};

let popup: ReturnType<typeof newPopup>;
let blocked: boolean;
let tab: { href: string };

beforeEach(() => {
  popup = newPopup();
  blocked = false;
  tab = { href: APP };
  page.window = { open: () => (blocked ? null : popup), location: tab, document: { body: {} } };
  page.getComputedStyle = () => ({ color: "black", backgroundColor: "white", fontFamily: "Inter" });
  const kept = new Map<string, string>();
  page.sessionStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  };
});

afterAll(() => {
  page.window = real.window;
  page.getComputedStyle = real.getComputedStyle;
  page.sessionStorage = real.sessionStorage;
});

test("it says what it is waiting for, then goes to the app's sign-in", async () => {
  let shown = "";
  const opened = await openAuthPopup(async () => {
    shown = popup.document.body.textContent;
    return VENDOR;
  });
  expect(shown).toBe("Opening the sign-in page…");
  expect(popup.location.href).toBe(VENDOR);
  expect(tab.href).toBe(APP);
  expect(opened).toBe(true);
});

test("closed before the address arrives, nothing else opens", async () => {
  const opened = await openAuthPopup(async () => {
    popup.close();
    return VENDOR;
  });
  expect(opened).toBe(false);
  expect(popup.location.href).toBe("about:blank");
  expect(tab.href).toBe(APP);
});

test("when the browser blocks it, the whole tab goes instead", async () => {
  blocked = true;
  expect(await openAuthPopup(async () => VENDOR)).toBe(true);
  expect(tab.href).toBe(VENDOR);
  expect(takeWholeTabSignIn()).toBe(true);
  expect(takeWholeTabSignIn()).toBe(false);
});

test("a window that opens after a blocked one isn't taken for the tab", async () => {
  blocked = true;
  await openAuthPopup(async () => VENDOR);
  blocked = false;
  let copied = true;
  await openAuthPopup(async () => {
    copied = takeWholeTabSignIn();
    return VENDOR;
  });
  expect(copied).toBe(false);
});

test("a sign-in that can't start closes it", async () => {
  const failed = openAuthPopup(async () => {
    throw new Error("Not today");
  });
  await expect(failed).rejects.toThrow("Not today");
  expect(popup.closed).toBe(true);
  expect(tab.href).toBe(APP);
});

test("one still on another site from an earlier try is used again", async () => {
  Object.defineProperty(popup, "document", {
    get() {
      throw new Error("SecurityError");
    },
  });
  await openAuthPopup(async () => VENDOR);
  expect(popup.location.href).toBe(VENDOR);
});
