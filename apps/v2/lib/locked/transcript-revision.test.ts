// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import {
  applyOwnWrite,
  knownRevision,
  observeRevision,
  openTranscriptSnapshot,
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

describe("the revision is taken only with a fully opened transcript", () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  test("revision advanced, decryption pending: a retry now names the old revision", async () => {
    observeRevision("t", 4); // the transcript on screen is at 4
    const gate = deferred();
    const opening = openTranscriptSnapshot({
      threadId: "t",
      rows: ["sealed-a", "sealed-b"],
      revision: 5, // delivered with the newer rows
      isCurrent: () => true,
      openRow: async (row) => {
        await gate.promise;
        return row.replace("sealed", "open");
      },
    });
    // Still decrypting: what a retry or edit would send.
    expect(knownRevision("t")).toBe(4);
    gate.resolve();
    expect(await opening).toEqual(["open-a", "open-b"]);
    expect(knownRevision("t")).toBe(5);
  });

  test("a snapshot superseded before it finished opening records nothing", async () => {
    observeRevision("t", 4);
    let current = true;
    const opening = openTranscriptSnapshot({
      threadId: "t",
      rows: ["sealed"],
      revision: 6,
      isCurrent: () => current,
      openRow: async (row) => row,
    });
    current = false;
    expect(await opening).toBeNull();
    expect(knownRevision("t")).toBe(4);
  });
});
