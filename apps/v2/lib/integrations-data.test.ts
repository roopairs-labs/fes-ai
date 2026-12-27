// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, test } from "bun:test";

import { openAuthPopup, takeLeftFrom } from "./integrations-data";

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
let tab: URL;

beforeEach(() => {
  popup = newPopup();
  blocked = false;
  tab = new URL(APP);
  const open = () => (blocked ? null : (popup = newPopup()));
  page.window = { open, location: tab, document: { body: {} } };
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
  expect(takeLeftFrom()).toBe("/integrations");
  expect(takeLeftFrom()).toBeNull();
});

test("a window that opens after a blocked one isn't taken for the tab", async () => {
  blocked = true;
  await openAuthPopup(async () => VENDOR);
  blocked = false;
  let copied: string | null = "nothing yet";
  await openAuthPopup(async () => {
    copied = takeLeftFrom();
    return VENDOR;
  });
  expect(copied).toBeNull();
});

test("a sign-in that can't start closes it", async () => {
  const failed = openAuthPopup(async () => {
    throw new Error("Not today");
  });
  await expect(failed).rejects.toThrow("Not today");
  expect(popup.closed).toBe(true);
  expect(tab.href).toBe(APP);
});

/* A slow app can still be getting its address when the next one starts. */
async function twoSignIns(first: () => string) {
  let answerFirst = () => {};
  const slow = openAuthPopup(async () => {
    await new Promise<void>((resolve) => (answerFirst = resolve));
    return first();
  });
  const slowPopup = popup;
  await openAuthPopup(async () => VENDOR);
  answerFirst();
  return { slow, slowPopup };
}

test("each app gets a window of its own, and the next one closes the last", async () => {
  const { slow, slowPopup } = await twoSignIns(() => "https://slow.test/authorize");
  expect(await slow).toBe(false);
  expect(slowPopup.closed).toBe(true);
  expect(slowPopup.location.href).toBe("about:blank");
  expect(popup.closed).toBe(false);
  expect(popup.location.href).toBe(VENDOR);
});

test("a slow app that can't start leaves the next one's window alone", async () => {
  const { slow } = await twoSignIns(() => {
    throw new Error("Not today");
  });
  await expect(slow).rejects.toThrow("Not today");
  expect(popup.closed).toBe(false);
  expect(popup.location.href).toBe(VENDOR);
});

test("when the browser blocks both, the tab goes to the one chosen last", async () => {
  blocked = true;
  const { slow } = await twoSignIns(() => "https://slow.test/authorize");
  expect(await slow).toBe(false);
  expect(tab.href).toBe(VENDOR);
});
