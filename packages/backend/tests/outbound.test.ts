import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { callOutbound, isTransientStatus, OutboundTimeoutError } from "../convex/outbound/call";

/* The time limit and the one second try, on a fake clock: no real waiting,
   and "at the limit" means exactly at the limit. */

const LIMIT = 1_000;
/** Longest pause before the second try. */
const PAUSE = 300;

/** A request that ignores its signal. */
const never = () => new Promise<never>(() => {});
/** A request that stays open until its signal ends it, the way fetch does. */
const untilStopped = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("The operation was aborted.")));
  });
const after = (ms: number, settle: () => unknown) =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      try {
        resolve(settle());
      } catch (error) {
        reject(error);
      }
    }, ms),
  );

/** Lets the promises that are ready run, without moving the clock. */
async function settle() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** Runs a call to its end, 10 ms at a time, and reports when and how it ended. */
async function finish(call: Promise<unknown>) {
  const started = Date.now();
  let end: { value?: unknown; error?: unknown; at: number } | undefined;
  call.then(
    (value) => (end = { value, at: Date.now() - started }),
    (error: unknown) => (end = { error, at: Date.now() - started }),
  );
  await settle();
  while (!end && Date.now() - started < LIMIT * 3) {
    jest.advanceTimersByTime(10);
    await settle();
  }
  if (!end) throw new Error("The call never ended.");
  return end;
}

const quiet = console.warn;
let warnings: string[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  warnings = [];
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
});

afterEach(() => {
  console.warn = quiet;
  jest.useRealTimers();
});

describe("the time limit", () => {
  test("an answer in time comes back, and no timer is left behind", async () => {
    const end = await finish(
      callOutbound("Vendor", () => after(200, () => "answer"), { timeoutMs: LIMIT }),
    );
    expect(end).toEqual({ value: "answer", at: 200 });
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a call that never answers is told to stop at the limit, and reads as a timeout", async () => {
    const end = await finish(callOutbound("Vendor", untilStopped, { timeoutMs: LIMIT }));
    expect(end.at).toBe(LIMIT);
    expect(end.error).toBeInstanceOf(OutboundTimeoutError);
    expect(String(end.error)).toContain("Vendor");
  });

  test("it covers every step together, not each one", async () => {
    const end = await finish(
      callOutbound(
        "Vendor",
        async (signal) => {
          await after(600, () => "headers");
          return await Promise.race([after(600, () => "body"), untilStopped(signal)]);
        },
        { timeoutMs: LIMIT },
      ),
    );
    expect(end.at).toBe(LIMIT);
    expect(end.error).toBeInstanceOf(OutboundTimeoutError);
  });

  test("a call that won't stop is left behind a moment later", async () => {
    const end = await finish(callOutbound("Vendor", never, { timeoutMs: LIMIT }));
    expect(end.at).toBe(LIMIT + 100);
    expect(end.error).toBeInstanceOf(OutboundTimeoutError);
    expect(jest.getTimerCount()).toBe(0);
  });

  /* In Convex's runtime a second abort() is not the no-op it is everywhere
     else. It throws outside any try block and ends the whole action, so the
     person gets a server error in place of the timeout message. */
  test("the signal is aborted once at the limit, and not at all before it", async () => {
    const abort = spyOn(AbortController.prototype, "abort");
    try {
      await finish(callOutbound("Vendor", async () => "answer", { timeoutMs: LIMIT }));
      await finish(
        callOutbound("Vendor", () => Promise.reject(new Error("dropped")), { timeoutMs: LIMIT }),
      );
      expect(abort).toHaveBeenCalledTimes(0);
      await finish(callOutbound("Vendor", never, { timeoutMs: LIMIT, retryIf: () => true }));
      expect(abort).toHaveBeenCalledTimes(1);
    } finally {
      abort.mockRestore();
    }
  });
});

describe("the second try", () => {
  const fault = new Error("dropped, token=abc123");
  const always = () => true;

  test("is not made unless the caller asks for it", async () => {
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        async () => {
          tries += 1;
          throw fault;
        },
        { timeoutMs: LIMIT },
      ),
    );
    expect(end).toEqual({ error: fault, at: 0 });
    expect(tries).toBe(1);
  });

  test("is not made for a failure the caller calls final", async () => {
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        async () => {
          tries += 1;
          throw fault;
        },
        { timeoutMs: LIMIT, retryIf: (error) => error !== fault },
      ),
    );
    expect(end).toEqual({ error: fault, at: 0 });
    expect(tries).toBe(1);
  });

  test("comes after a short pause and can save the call", async () => {
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        async () => {
          tries += 1;
          if (tries === 1) throw fault;
          return "answer";
        },
        { timeoutMs: LIMIT, retryIf: always },
      ),
    );
    expect(end.value).toBe("answer");
    expect(end.at).toBeGreaterThanOrEqual(PAUSE / 2);
    expect(end.at).toBeLessThanOrEqual(PAUSE);
    expect(tries).toBe(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("is the last one, and its failure is the one reported", async () => {
    const failures = [fault, new Error("still down"), new Error("a third try")];
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        async () => {
          throw failures[tries++];
        },
        { timeoutMs: LIMIT, retryIf: always },
      ),
    );
    expect(end.error).toBe(failures[1]);
    expect(tries).toBe(2);
  });

  test("only gets the time that is left", async () => {
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        (signal) => {
          tries += 1;
          return tries === 1
            ? after(500, () => {
                throw fault;
              })
            : untilStopped(signal);
        },
        { timeoutMs: LIMIT, retryIf: always },
      ),
    );
    expect(end.at).toBe(LIMIT);
    expect(end.error).toBeInstanceOf(OutboundTimeoutError);
    expect(tries).toBe(2);
  });

  test("is skipped when the pause would not fit, and the real failure is kept", async () => {
    let tries = 0;
    const end = await finish(
      callOutbound(
        "Vendor",
        () => {
          tries += 1;
          return after(LIMIT - 50, () => {
            throw fault;
          });
        },
        { timeoutMs: LIMIT, retryIf: always },
      ),
    );
    expect(end).toEqual({ error: fault, at: LIMIT - 50 });
    expect(tries).toBe(1);
  });

  test("is logged by service name only, never with the failure's own text", async () => {
    await finish(
      callOutbound(
        "Vendor",
        async () => {
          throw fault;
        },
        { timeoutMs: LIMIT, retryIf: always },
      ),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Vendor");
    expect(warnings[0]).not.toContain("abc123");
  });
});

test("statuses that can clear by themselves", () => {
  for (const status of [408, 429, 500, 502, 503, 504]) {
    expect([status, isTransientStatus(status)]).toEqual([status, true]);
  }
  for (const status of [200, 301, 400, 401, 403, 404, 409, 410, 422]) {
    expect([status, isTransientStatus(status)]).toEqual([status, false]);
  }
});
