// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAutosave } from "./use-autosave";

/* Typing saves by itself. Leaving never drops the last edit, and a save that
   fails is said out loud and can be sent again. */

let sent: string[];
let answers: { ok: () => void; fail: () => void }[];
let lost: number;
const save = (text: string) => {
  sent.push(text);
  return new Promise<void>((resolve, reject) =>
    answers.push({ ok: resolve, fail: () => reject(new Error("Server Error")) }),
  );
};
const onLost = () => {
  lost += 1;
};

let seen: ReturnType<typeof useAutosave>;
function Editor() {
  const autosave = useAutosave(save, onLost, "old");
  useEffect(() => {
    seen = autosave;
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
const browser = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
let root: Root;

const type = (text: string) => act(() => seen.change(text, "old"));
const pause = () => act(() => jest.advanceTimersByTime(600));
const answer = (index: number, how: "ok" | "fail") => act(async () => answers[index][how]());
const close = () => act(() => root.unmount());

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, { window: browser, IS_REACT_ACT_ENVIRONMENT: true });
});
beforeEach(() => {
  [sent, answers, lost] = [[], [], 0];
  root = createRoot(container);
  act(() => root.render(<Editor />));
});
afterEach(close);
afterAll(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

test("saves once, a moment after the last key", () => {
  type("a");
  type("ab");
  expect(sent).toEqual([]);
  pause();
  expect(sent).toEqual(["ab"]);
});

test("closing right after typing still saves", () => {
  type("last words");
  close();
  expect(sent).toEqual(["last words"]);
});

test.each(["focusout", "beforeunload", "pagehide"])("leaving right after typing still saves, once (%s)", (leaving: string) => {
  type("last words");
  act(() => browser.dispatchEvent(new Event(leaving)));
  act(() => browser.dispatchEvent(new Event("pagehide")));
  expect(sent).toEqual(["last words"]);
});

test("closing sends nothing twice", () => {
  type("a");
  pause();
  close();
  expect(sent).toEqual(["a"]);
});

test("typing and taking it back leaves the old text on the server", () => {
  type("oops");
  type("old");
  pause();
  expect(sent).toEqual(["old"]);
});

test("a failed save shows until it goes through", async () => {
  type("a");
  pause();
  await answer(0, "fail");
  expect(seen.failed).toBe(true);
  act(() => seen.retry());
  await answer(1, "ok");
  expect(sent).toEqual(["a", "a"]);
  expect(seen.failed).toBe(false);
});

test("a late failure says nothing about text a newer save has replaced", async () => {
  type("a");
  pause();
  type("ab");
  pause();
  await answer(1, "ok");
  await answer(0, "fail");
  expect(seen.failed).toBe(false);
});

test("closing with a failed save tries once more, then says it was lost", async () => {
  type("a");
  pause();
  await answer(0, "fail");
  close();
  expect(sent).toEqual(["a", "a"]);
  expect(lost).toBe(0);
  await answer(1, "fail");
  expect(lost).toBe(1);
});

test("a letter taken back on a slow connection is saved too", async () => {
  type("a");
  pause();
  type("ab");
  pause();
  type("a");
  await answer(0, "ok");
  pause();
  expect(sent).toEqual(["a", "ab", "a"]);
});
