// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import { useFollowsReply } from "./use-follows-reply";

/** The last message grows on screen. */
let grow = () => {};
class Sizes {
  constructor(changed: () => void) {
    grow = changed;
  }
  observe() {}
  disconnect() {
    grow = () => {};
  }
}
const viewport = { querySelectorAll: () => [{}] } as unknown as HTMLElement;

let follows: boolean;
function View({ generating }: { generating: boolean }) {
  const now = useFollowsReply(generating, viewport);
  useEffect(() => {
    follows = now;
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as Record<string, unknown>;
const realPage = Object.fromEntries(
  ["window", "document", "ResizeObserver", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"].map(
    (name) => [name, page[name]],
  ),
);
const browser = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
let root: Root;

const show = (generating: boolean) => act(() => root.render(<View generating={generating} />));
const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, {
    window: browser,
    document: {},
    ResizeObserver: Sizes,
    requestAnimationFrame: (draw: () => void) => setTimeout(draw, 16),
    cancelAnimationFrame: clearTimeout,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
beforeEach(() => {
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

test("a chat at rest isn't followed", () => {
  show(false);
  expect(follows).toBe(false);
});

test("a reply is followed for as long as its last words still come in, and then left alone", () => {
  show(true);
  wait(60_000);
  expect(follows).toBe(true);
  show(false);
  for (let i = 0; i < 5; i++) {
    wait(400);
    act(() => grow());
  }
  expect(follows).toBe(true);
  wait(600);
  expect(follows).toBe(false);
});

test("something opened in a chat at rest doesn't start following again", () => {
  show(true);
  show(false);
  wait(600);
  act(() => grow());
  expect(follows).toBe(false);
});

test("the next reply is followed to its own end", () => {
  show(true);
  show(false);
  wait(300);
  show(true);
  wait(1_000);
  expect(follows).toBe(true);
  show(false);
  wait(300);
  expect(follows).toBe(true);
  wait(300);
  expect(follows).toBe(false);
});
