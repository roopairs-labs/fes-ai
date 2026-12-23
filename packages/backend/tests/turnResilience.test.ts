import { expect, test } from "bun:test";

import { createMutationQueue } from "../convex/inference/mutationQueue";
import {
  isTransientConvexError,
  retryTransient,
} from "../convex/inference/transient";
import {
  BUSY_TURN_MESSAGE,
  turnErrorMessage,
} from "../convex/inference/turnErrors";
import {
  TOOL_DEADLINE_MESSAGE,
  withToolDeadline,
} from "../convex/inference/toolDeadline";

const TIMEOUT = new Error(
  "Uncaught Error: Function execution timed out (maximum duration: 1s)",
);

test("Convex 1s timeouts are transient; real failures are not", () => {
  expect(isTransientConvexError(TIMEOUT)).toBe(true);
  expect(isTransientConvexError(new Error("Assistant message not found"))).toBe(false);
  expect(isTransientConvexError("nope")).toBe(false);
});

test("retryTransient retries a timed-out call and returns its result", async () => {
  let calls = 0;
  const result = await retryTransient(
    async () => {
      calls += 1;
      if (calls < 3) throw TIMEOUT;
      return "ok";
    },
    { sleep: async () => {} },
  );
  expect(result).toBe("ok");
  expect(calls).toBe(3);
});

test("retryTransient gives up after its attempts and never retries real errors", async () => {
  let calls = 0;
  await expect(
    retryTransient(
      async () => {
        calls += 1;
        throw TIMEOUT;
      },
      { attempts: 2, sleep: async () => {} },
    ),
  ).rejects.toBe(TIMEOUT);
  expect(calls).toBe(2);

  let real = 0;
  const failure = new Error("Thread not found");
  await expect(
    retryTransient(
      async () => {
        real += 1;
        throw failure;
      },
      { sleep: async () => {} },
    ),
  ).rejects.toBe(failure);
  expect(real).toBe(1);
});

test("the mutation queue retries a mutation that timed out (it never committed)", async () => {
  let calls = 0;
  const ctx = {
    runMutation: async () => {
      calls += 1;
      if (calls === 1) throw TIMEOUT;
      return "saved";
    },
  };
  const runMutation = createMutationQueue(ctx as never, { sleep: async () => {} });
  await expect(runMutation({} as never, {} as never)).resolves.toBe("saved");
  expect(calls).toBe(2);
});

test("a busy-server failure reads as a retryable sentence, not a provider error", () => {
  expect(turnErrorMessage(TIMEOUT)).toBe(BUSY_TURN_MESSAGE);
  expect(BUSY_TURN_MESSAGE).not.toMatch(/AI provider error|Function execution/);
  expect(BUSY_TURN_MESSAGE).not.toContain("\u2014");
  expect(turnErrorMessage(new Error("rate limited"))).toBe(
    "AI provider error: rate limited",
  );
  expect(turnErrorMessage("x")).toBe("AI provider request failed.");
});

test("a tool past its deadline hands the model a partial-answer note instead of hanging", async () => {
  const slow = withToolDeadline(
    { execute: () => new Promise<string>(() => {}) },
    { ms: 20 },
  );
  const fast = withToolDeadline({ execute: async () => "result" }, { ms: 1000 });
  await expect(slow.execute!({} as never, {} as never)).resolves.toBe(
    TOOL_DEADLINE_MESSAGE,
  );
  await expect(fast.execute!({} as never, {} as never)).resolves.toBe("result");
  expect(TOOL_DEADLINE_MESSAGE).toMatch(/answer with what you have/i);
});

test("a tool without execute passes through untouched", () => {
  const bare = { description: "client tool" };
  expect(withToolDeadline(bare, { ms: 10 })).toBe(bare);
});

import { failedTurnPatch } from "../convex/streamWatchdog";
import { TURN_SETUP_FAILED_MESSAGE, setupErrorMessage } from "../convex/inference/turnErrors";

test("a turn that died before its error path settles at once, keeping saved cards", () => {
  const card = { kind: "fes_listings", fes: { tool: "search_companies" } } as never;
  const shimmer = { kind: "thought", pending: true, text: "" } as never;
  const patch = failedTurnPatch(
    { status: "thinking", phases: [card, shimmer] },
    "busy",
    5,
  );
  expect(patch?.status).toBe("error");
  expect(patch?.content).toBe("busy");
  expect(patch?.updatedAt).toBe(5);
  expect(patch && "phases" in patch ? patch.phases : null).toEqual([card]);
});

test("a reply that already has a terminal status is left alone", () => {
  for (const status of ["error", "complete", "stopped"] as const) {
    expect(failedTurnPatch({ status, phases: [] }, "x", 1)).toBeNull();
  }
});

test("setup failures read as busy when transient, plain otherwise", () => {
  expect(setupErrorMessage(TIMEOUT)).toBe(BUSY_TURN_MESSAGE);
  expect(setupErrorMessage(new Error("Thread not found"))).toBe(TURN_SETUP_FAILED_MESSAGE);
});

test("the watchdog's interrupted copy has no em dash", async () => {
  const { INTERRUPTED_TURN_MESSAGE } = await import("../convex/streamWatchdog");
  expect(INTERRUPTED_TURN_MESSAGE).not.toContain("\u2014");
});

import { STALLED_TURN_MESSAGE } from "../convex/inference/turnErrors";

test("a stalled model stream reads as a plain, retryable stop", () => {
  const stall = new DOMException("Chunk timeout of 120000ms exceeded", "TimeoutError");
  expect(turnErrorMessage(stall)).toBe(STALLED_TURN_MESSAGE);
  expect(STALLED_TURN_MESSAGE).not.toContain("\u2014");
});
