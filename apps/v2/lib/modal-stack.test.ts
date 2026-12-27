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

/** A map with a company's profile opened from it. */
function mapThenProfile() {
  const [app, map, profile] = [{ inert: false }, { inert: false }, { inert: false }];
  const children = [app, map, profile];
  const stack = createModalStack({ body: { style: { overflow: "" }, children } });
  return { app, map, profile, children, closeMap: stack.push(map), closeProfile: stack.push(profile) };
}

test("a dialog opened while the overlay before it slides away can be used", () => {
  const { app, profile, children, closeMap, closeProfile } = mapThenProfile();
  const dialog = { inert: false };
  children.push(dialog);
  closeMap();
  expect([app.inert, profile.inert, dialog.inert]).toEqual([true, false, false]);
  closeProfile();
  expect([app.inert, dialog.inert]).toEqual([false, false]);
});

test("closing the top one of two gives back only the one under it", () => {
  const { app, map, closeMap, closeProfile } = mapThenProfile();
  expect([app.inert, map.inert]).toEqual([true, true]);
  closeProfile();
  expect([app.inert, map.inert]).toEqual([true, false]);
  closeMap();
  expect(app.inert).toBe(false);
});
