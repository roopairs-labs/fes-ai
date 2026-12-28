// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import { useTypewriter } from "./use-typewriter";

/* A running reply types itself out at a steady pace. A finished one doesn't
   keep anyone waiting for words that are already here. */

const WRITTEN = "Check the condenser fan. ";
const REST = "Then clean the coil, and look at the door gasket while you are there. ".repeat(4);

let seen: ReturnType<typeof useTypewriter>;
function Reply({ text, ended }: { text: string; ended: boolean }) {
  const frame = useTypewriter(text, true, false, ended);
  useEffect(() => {
    seen = frame;
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; document?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, document: page.document, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
const browser = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} });
let root: Root;

const show = (text: string, ended: boolean) => act(() => root.render(<Reply text={text} ended={ended} />));
const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

beforeAll(() => {
  jest.useFakeTimers();
  Object.assign(page, {
    window: browser,
    document: { hidden: false, addEventListener: () => {}, removeEventListener: () => {} },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
});
beforeEach(() => {
  root = createRoot(container);
  show(WRITTEN, false);
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

test("a running reply is still typing after a quarter of a second", () => {
  show(WRITTEN + REST, false);
  wait(280);
  expect(seen.caughtUp).toBe(false);
  expect(seen.text.length).toBeGreaterThan(WRITTEN.length);
});

test("a finished reply is whole by then", () => {
  show(WRITTEN + REST, true);
  wait(28);
  expect(seen.caughtUp).toBe(false);
  wait(252);
  expect(seen).toEqual({ text: WRITTEN + REST, caughtUp: true });
});

test("a reply that ends while it types speeds up from where it is", () => {
  show(WRITTEN + REST, false);
  wait(140);
  const { length } = seen.text;
  show(WRITTEN + REST, true);
  expect(seen.text.length).toBe(length);
  wait(252);
  expect(seen).toEqual({ text: WRITTEN + REST, caughtUp: true });
});

test("a very long reply ends within a tenth of a second", () => {
  const long = REST.repeat(80);
  show(long, true);
  wait(100);
  expect(seen).toEqual({ text: long, caughtUp: true });
});
