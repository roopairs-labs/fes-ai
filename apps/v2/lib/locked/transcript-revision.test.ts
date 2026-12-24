// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import {
  applyOwnWrite,
  knownRevision,
  observeRevision,
  resetKnownRevisions,
} from "./transcript-revision";

beforeEach(() => resetKnownRevisions());

describe("this tab's copy of a locked thread's transcript revision", () => {
  test("starts at 0 and follows the subscription, never backwards", () => {
    expect(knownRevision("t")).toBe(0);
    observeRevision("t", 3);
    observeRevision("t", 2);
    expect(knownRevision("t")).toBe(3);
  });

  test("its own write carries it on, so its next retry isn't stale", () => {
    observeRevision("t", 3);
    applyOwnWrite("t", { before: 3, after: 4 });
    expect(knownRevision("t")).toBe(4);
  });

  test("an own write that skipped another tab's write is not taken", () => {
    observeRevision("t", 3);
    // Another tab wrote 3 -> 4 unseen; this tab's write went 4 -> 5.
    applyOwnWrite("t", { before: 4, after: 5 });
    expect(knownRevision("t")).toBe(3);
    // The subscription brings it once the tab has the transcript.
    observeRevision("t", 5);
    expect(knownRevision("t")).toBe(5);
  });

  test("threads are kept apart", () => {
    observeRevision("a", 7);
    expect(knownRevision("b")).toBe(0);
  });
});
