// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { offlineHintVisible, outageOf } from "./connection-hint";

const up = { isWebSocketConnected: true, hasEverConnected: true, connectionCount: 1 };
const down = { ...up, isWebSocketConnected: false };

describe("the composer's offline hint", () => {
  test("never connected yet (loading, not offline): nothing", () => {
    const loading = { isWebSocketConnected: false, hasEverConnected: false, connectionCount: 0 };
    expect(outageOf(loading)).toBeNull();
    expect(offlineHintVisible(loading, 0)).toBe(false);
  });

  test("a drop shorter than the delay: nothing (the timer hasn't marked it)", () => {
    expect(offlineHintVisible(down, null)).toBe(false);
  });

  test("a drop that lasted the delay: the hint shows", () => {
    expect(offlineHintVisible(down, outageOf(down))).toBe(true);
  });

  test("reconnecting hides it at once", () => {
    const back = { ...up, connectionCount: 2 };
    expect(offlineHintVisible(back, outageOf(down))).toBe(false);
  });

  test("a later outage waits its own delay, not the last one's", () => {
    const secondDrop = { ...down, connectionCount: 2 };
    expect(offlineHintVisible(secondDrop, outageOf(down))).toBe(false);
    expect(offlineHintVisible(secondDrop, outageOf(secondDrop))).toBe(true);
  });
});
