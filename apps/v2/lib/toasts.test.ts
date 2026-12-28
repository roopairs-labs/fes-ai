// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";

import { holdToastsWhile, requestDelete, showToast, undoDelete } from "./toasts";

const pass = async (seconds: number) => {
  jest.advanceTimersByTime(seconds * 1_000);
  /* A delete goes out in a microtask after its time is up. */
  await Promise.resolve();
};

function deleteChat(id = "chat") {
  const commit = mock(() => Promise.resolve());
  requestDelete({ id, message: `Deleted "${id}"`, commit });
  return commit;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("a delete with Undo", () => {
  test("goes out once, after twenty seconds", async () => {
    const commit = deleteChat();
    await pass(19);
    expect(commit).not.toHaveBeenCalled();
    await pass(1);
    expect(commit).toHaveBeenCalledTimes(1);
    await pass(600);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  test("never goes out after Undo", async () => {
    const commit = deleteChat();
    await pass(19);
    undoDelete("chat");
    await pass(600);
    expect(commit).not.toHaveBeenCalled();
  });

  test("asked for twice, starts its time over and goes out once", async () => {
    const first = deleteChat();
    await pass(15);
    const second = deleteChat();
    await pass(19);
    expect(second).not.toHaveBeenCalled();
    await pass(600);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("waits while someone is on a toast, then goes on with the time it had left", async () => {
    const commit = deleteChat();
    await pass(15);
    const release = holdToastsWhile(() => true);
    await pass(600);
    expect(commit).not.toHaveBeenCalled();
    release();
    await pass(4);
    expect(commit).not.toHaveBeenCalled();
    await pass(1);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  test("gets no extra time in a hidden tab, where Safari's timers tick every 20 seconds", async () => {
    const every = globalThis.setInterval;
    const slow = spyOn(globalThis, "setInterval").mockImplementation((tick: () => void) => every(tick, 20_000));
    const commit = deleteChat();
    slow.mockRestore();
    await pass(20);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

test("a message stays five seconds, and a long one longer at the same pace", async () => {
  showToast("Couldn't save that. Try again.");
  await pass(4);
  expect(jest.getTimerCount()).toBe(1);
  await pass(1);
  expect(jest.getTimerCount()).toBe(0);

  showToast("x".repeat(77));
  await pass(9);
  expect(jest.getTimerCount()).toBe(1);
  await pass(1);
  expect(jest.getTimerCount()).toBe(0);
});

test("no clock is left running once a toast is gone", async () => {
  deleteChat("undone");
  undoDelete("undone");
  deleteChat("asked twice");
  deleteChat("asked twice");
  expect(jest.getTimerCount()).toBe(1);
  await pass(20);
  expect(jest.getTimerCount()).toBe(0);
});
