// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { createModalStack } from "./modal-stack";

test("toasts can still be used over an overlay", () => {
  const app = { inert: false };
  const toasts = { inert: false, ariaLive: "polite" };
  const overlay = { inert: false };
  const stack = createModalStack({
    body: { style: { overflow: "" }, children: [app, toasts, overlay] },
  });
  const close = stack.push(overlay);
  expect([app.inert, toasts.inert, overlay.inert]).toEqual([true, false, false]);
  close();
  expect([app.inert, toasts.inert, overlay.inert]).toEqual([false, false, false]);
});
