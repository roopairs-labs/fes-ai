// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { nextLoadState } from "./map-load";

describe("a map style that can't be fetched", () => {
  test("fails the map at once instead of waiting for the deadline", () => {
    expect(nextLoadState("loading", "no-style")).toBe("failed");
  });

  test("never takes away a map that is already showing", () => {
    expect(nextLoadState("ready", "no-style")).toBe("ready");
  });
});
