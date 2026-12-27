// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import type { ConvexReactClient } from "convex/react";

import { isThreadWarm, warmThread } from "./thread-warm";

/** A client that counts what it is asked and answers with `page`. */
function clientWith(page: () => Promise<unknown>) {
  const client = { asked: 0, query: () => (client.asked++, page()) };
  return client as typeof client & ConvexReactClient;
}

test("a chat is read once at a time, and again by the next client when the last one closed on it", async () => {
  const closed = clientWith(() => new Promise(() => {}));
  void warmThread(closed, "fryer", 1);
  void warmThread(closed, "fryer", 1);
  expect(closed.asked).toBe(1);

  const open = clientWith(async () => ({ page: [] }));
  await warmThread(open, "fryer", 1);
  expect(open.asked).toBe(1);
  expect(isThreadWarm("fryer", 1)).toBe(true);
});
