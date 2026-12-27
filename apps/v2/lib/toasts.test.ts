// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";

import {
  holdToastsWhile,
  requestDelete,
  resumeDeletes,
  sendPendingDeletes,
  showToast,
  undoDelete,
} from "./toasts";
import { keepUnsentDeletes, readUnsentDeletes } from "./unsent-deletes";

const pass = async (seconds: number) => {
  jest.advanceTimersByTime(seconds * 1_000);
  /* A delete is over a few microtasks after it goes out. */
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function deleteChat(id = "chat", answer: Promise<unknown> = Promise.resolve()) {
  const commit = mock(() => answer);
  requestDelete({ id, message: `Deleted "${id}"`, commit });
  return commit;
}

const page = globalThis as { window?: unknown; localStorage?: unknown };
const realPage = { window: page.window, localStorage: page.localStorage };
let tab: EventTarget;

beforeEach(() => {
  jest.useFakeTimers();
  tab = new EventTarget();
  const stored = new Map<string, string>();
  Object.assign(page, {
    window: tab,
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
});
afterEach(() => {
  jest.useRealTimers();
  Object.assign(page, realPage);
});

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

describe("leaving while a delete waits for Undo", () => {
  /* What a computer's browser gives, and what an iPhone gives. */
  for (const signs of [["beforeunload", "pagehide"], ["pagehide"]]) {
    test(`${signs.join(", then ")} sends it at once, and only once`, async () => {
      const commit = deleteChat();
      await pass(5);
      tab.dispatchEvent(new Event(signs[0]));
      /* Nothing on the page runs after this. */
      expect(commit).toHaveBeenCalledTimes(1);
      for (const sign of signs) tab.dispatchEvent(new Event(sign));
      await pass(600);
      expect(commit).toHaveBeenCalledTimes(1);
    });
  }

  test("sends nothing after Undo", async () => {
    const commit = deleteChat();
    undoDelete("chat");
    tab.dispatchEvent(new Event("beforeunload"));
    expect(commit).not.toHaveBeenCalled();
  });

  test("leaves nothing listening once no delete waits", async () => {
    const removed = spyOn(tab, "removeEventListener");
    deleteChat("one");
    deleteChat("two");
    undoDelete("one");
    expect(removed).not.toHaveBeenCalled();
    await sendPendingDeletes();
    expect(removed.mock.calls.map(([sign]: string[]) => sign)).toEqual(["beforeunload", "pagehide"]);
  });
});

describe("a delete the server hasn't answered when the page goes", () => {
  /** What every visit starts with. */
  const visit = (userId: string) => {
    const commit = mock(() => Promise.resolve());
    resumeDeletes({ userId, commit, errorMessage: "Couldn't finish deleting a chat." });
    return commit;
  };

  test("is kept for the next visit, until the answer comes after all", async () => {
    visit("dana");
    let answer = () => {};
    deleteChat("slow", new Promise<void>((resolve) => (answer = resolve)));
    keepUnsentDeletes("dana", ["from another tab"]);
    tab.dispatchEvent(new Event("pagehide"));
    expect(readUnsentDeletes("dana")).toEqual(["from another tab", "slow"]);
    answer();
    await pass(0);
    expect(readUnsentDeletes("dana")).toEqual(["from another tab"]);
  });

  test("goes out at once on that person's next visit, and only once", async () => {
    keepUnsentDeletes("dana", ["left"]);
    expect(visit("luis")).not.toHaveBeenCalled();
    const commit = visit("dana");
    expect(commit.mock.calls).toEqual([["left"]]);
    expect(visit("dana")).not.toHaveBeenCalled();
    await pass(600);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(readUnsentDeletes("dana")).toEqual([]);
  });

  test("can still be undone in a tab that stayed open", async () => {
    const commit = deleteChat("chat");
    keepUnsentDeletes("dana", ["chat"]);
    expect(visit("dana")).not.toHaveBeenCalled();
    undoDelete("chat");
    await pass(600);
    expect(commit).not.toHaveBeenCalled();
    expect(readUnsentDeletes("dana")).toEqual([]);
  });
});

test("sending what waits is done once the server has answered every delete, also one that failed", async () => {
  let answer = () => {};
  const slow = deleteChat("slow", new Promise<void>((resolve) => (answer = resolve)));
  await pass(20);
  const refused = deleteChat("refused", Promise.reject(new Error("Server Error")));
  const kept = deleteChat("kept");
  undoDelete("kept");

  const done = mock();
  void sendPendingDeletes().then(done);
  await pass(0);
  expect(refused).toHaveBeenCalledTimes(1);
  expect(done).not.toHaveBeenCalled();

  answer();
  await pass(0);
  expect(done).toHaveBeenCalledTimes(1);
  expect(slow).toHaveBeenCalledTimes(1);
  expect(kept).not.toHaveBeenCalled();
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
