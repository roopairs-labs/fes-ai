// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { ChatMessage } from "../messages";
import { lockedSendHistory } from "./send-history";
import {
  isTranscriptChanged,
  latestUpdatedAt,
  retryWhileTranscriptChanges,
} from "./transcript-retry";

const message = (id: string, createdAt: number, updatedAt?: number): ChatMessage =>
  ({ id, role: "user", content: id, createdAt, updatedAt }) as ChatMessage;

describe("a locked send waits for the whole history", () => {
  test("still loading (undefined) is not an empty thread", () => {
    expect(lockedSendHistory({ threadId: "t1", messages: undefined }, "t1")).toBeNull();
  });

  test("a report for another thread is not this thread's history", () => {
    expect(lockedSendHistory({ threadId: "t2", messages: [message("a", 1)] }, "t1")).toBeNull();
  });

  test("an empty but loaded thread is ready, and marks the first turn", () => {
    expect(lockedSendHistory({ threadId: "t1", messages: [] }, "t1")).toEqual([]);
  });

  test("a loaded history goes out whole", () => {
    const history = [message("a", 1), message("b", 2)];
    expect(lockedSendHistory({ threadId: "t1", messages: history }, "t1")).toBe(history);
  });
});

describe("lock and unlock retry a stale read", () => {
  test("latestUpdatedAt takes the newest write, falling back to createdAt", () => {
    expect(latestUpdatedAt([message("a", 5, 9), message("b", 12), message("c", 3, 4)])).toBe(12);
    expect(latestUpdatedAt([])).toBe(0);
  });

  test("retries only on TRANSCRIPT_CHANGED, at most three attempts", async () => {
    const changed = Object.assign(new Error("x"), { data: { code: "TRANSCRIPT_CHANGED" } });
    let calls = 0;
    expect(
      await retryWhileTranscriptChanges(async () => {
        calls += 1;
        if (calls < 3) throw changed;
        return "done";
      }),
    ).toBe("done");
    expect(calls).toBe(3);

    calls = 0;
    await expect(
      retryWhileTranscriptChanges(async () => {
        calls += 1;
        throw changed;
      }),
    ).rejects.toBe(changed);
    expect(calls).toBe(3);

    calls = 0;
    const other = new Error("network");
    await expect(
      retryWhileTranscriptChanges(async () => {
        calls += 1;
        throw other;
      }),
    ).rejects.toBe(other);
    expect(calls).toBe(1);
    expect(isTranscriptChanged(changed)).toBe(true);
    expect(isTranscriptChanged(null)).toBe(false);
  });
});
