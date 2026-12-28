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

describe("a delete that the server hears about", () => {
  /* The answer to a request is a few microtasks away. */
  const answered = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  function deleteChat(start: () => Promise<unknown>, restore = mock(() => Promise.resolve())) {
    const commit = mock(() => Promise.resolve());
    requestDelete({ id: "chat", message: "Deleted", start, restore, commit });
    return { restore, commit };
  }

  test("goes out when its time is up, and says nothing about Undo", async () => {
    const { restore, commit } = deleteChat(async () => true);
    await answered();
    await pass(20);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  });

  test("starts its time only once the server has it", async () => {
    const slow = Promise.withResolvers<boolean>();
    const { commit } = deleteChat(() => slow.promise);
    await pass(600);
    expect(commit).not.toHaveBeenCalled();
    slow.resolve(true);
    await answered();
    await pass(19);
    expect(commit).not.toHaveBeenCalled();
    await pass(1);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  test("tells the server about Undo, once, also before the server has answered", async () => {
    const { restore, commit } = deleteChat(async () => true);
    undoDelete("chat");
    undoDelete("chat");
    expect(restore).toHaveBeenCalledTimes(1);
    await answered();
    expect(jest.getTimerCount()).toBe(0);
    await pass(600);
    expect(commit).not.toHaveBeenCalled();
  });

  for (const [why, start] of [
    ["was brought back in another tab", async () => false],
    ["couldn't start", () => Promise.reject(new Error("Server Error"))],
  ] as const) {
    test(`stops when it ${why}, and says so`, async () => {
      const { restore, commit } = deleteChat(start);
      await answered();
      /* Only the message that says so is still on a clock. */
      expect(jest.getTimerCount()).toBe(1);
      await pass(600);
      expect(commit).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
    });
  }

  test("isn't stopped by a late answer about an earlier one", async () => {
    const late = Promise.withResolvers<boolean>();
    deleteChat(() => late.promise);
    undoDelete("chat");
    const { commit } = deleteChat(async () => true);
    late.resolve(false);
    await answered();
    await pass(20);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  test("says so when Undo fails", async () => {
    deleteChat(async () => true, mock(() => Promise.reject(new Error("gone"))));
    undoDelete("chat");
    expect(jest.getTimerCount()).toBe(0);
    await answered();
    expect(jest.getTimerCount()).toBe(1);
    await pass(5);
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
