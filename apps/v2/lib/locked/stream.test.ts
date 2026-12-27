// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import {
  beginLockedTurn,
  clearLockedTurn,
  isLockedTurnRunning,
  LOCKED_CUT_OFF_MESSAGE,
  LOCKED_NO_REPLY_MESSAGE,
  readLockedTurn,
  runLockedTurn,
  runLockedTurnWhenReady,
  stopLockedTurn,
} from "./stream";

/* The tab's reading of /locked-stream. A "settled" line means another tab
   retried this reply (or it already settled): the turn reports it so the
   caller writes nothing, instead of treating the close as a finished reply
   and sealing over the newer attempt. */

const realFetch = globalThis.fetch;
const sentBodies: unknown[] = [];

function serve(lines: object[], status = 200) {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
    const body = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    return new Response(body, { status });
  }) as typeof fetch;
}

const request = {
  threadId: "t1",
  assistantId: "a1",
  model: "Fast",
  thinking: false,
  messages: [{ role: "user" as const, content: "hi" }],
  token: "token",
  attemptId: "attempt-1",
};

process.env.NEXT_PUBLIC_CONVEX_SITE_URL = "https://example.convex.site";

afterEach(() => {
  globalThis.fetch = realFetch;
  sentBodies.length = 0;
});

describe("locked stream terminal events", () => {
  test("settled ends the turn and is reported, with the attempt id sent", async () => {
    serve([{ t: "delta", v: "Hel" }, { t: "settled" }]);
    const result = await runLockedTurn(request);
    expect(result.settled).toBe(true);
    expect(result.error).toBeUndefined();
    expect((sentBodies[0] as { attemptId?: string }).attemptId).toBe("attempt-1");
  });

  test("a stale attempt refused up front (409) is settled too", async () => {
    serve([{ t: "settled" }], 409);
    const result = await runLockedTurn({ ...request, assistantId: "a2" });
    expect(result.settled).toBe(true);
    expect(result.text).toBe("");
  });

  test("done is a normal finish, not settled", async () => {
    serve([{ t: "delta", v: "Hello" }, { t: "done", outputTokens: 2, durationMs: 5 }]);
    const result = await runLockedTurn({ ...request, assistantId: "a3" });
    expect(result.settled).toBeUndefined();
    expect(result.text).toBe("Hello");
  });
});

describe("Stop while the token is still on its way", () => {
  test("the turn is running (stoppable) before the token arrives", () => {
    const controller = beginLockedTurn("early");
    expect(isLockedTurnRunning("early")).toBe(true);
    stopLockedTurn("early");
    expect(controller.signal.aborted).toBe(true);
    expect(isLockedTurnRunning("early")).toBe(false);
  });

  test("stopped during token acquisition: no request is sent, the turn reports stopped", async () => {
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      return new Response("");
    }) as unknown as typeof fetch;
    // What drive does: register the turn, then wait for the token.
    const controller = beginLockedTurn("a-stop");
    let deliver!: (token: string) => void;
    const token = new Promise<string>((resolve) => {
      deliver = resolve;
    });
    const running = (async () =>
      runLockedTurn({ ...request, assistantId: "a-stop", token: await token }, controller))();
    stopLockedTurn("a-stop"); // Stop pressed while the token is pending
    deliver("token");
    const result = await running;
    expect(fetched).toBe(0);
    expect(result.stopped).toBe(true);
    expect(result.error).toBeUndefined();
    expect(isLockedTurnRunning("a-stop")).toBe(false);
  });

  test("not stopped: the begun controller carries the request as before", async () => {
    serve([{ t: "delta", v: "hi" }, { t: "done", outputTokens: 1, durationMs: 2 }]);
    const controller = beginLockedTurn("a-go");
    const result = await runLockedTurn({ ...request, assistantId: "a-go" }, controller);
    expect(result.text).toBe("hi");
    expect(result.stopped).toBeUndefined();
    expect(sentBodies).toHaveLength(1);
  });
});

describe("a hung token never holds a stopped turn open", () => {
  test("token never arrives, Stop: settles stopped right away, nothing sent", async () => {
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      return new Response("");
    }) as unknown as typeof fetch;
    const controller = beginLockedTurn("hung");
    const settling = runLockedTurnWhenReady({
      assistantId: "hung",
      controller,
      acquire: () => new Promise<string | null>(() => {}), // hangs forever
      request: (token) => ({ ...request, assistantId: "hung", token }),
    });
    stopLockedTurn("hung");
    const result = await settling; // resolves without the token
    expect(result).toEqual({ text: "", stopped: true });
    expect(fetched).toBe(0);
    clearLockedTurn("hung", controller);
  });

  test("a token that arrives after Stop is ignored", async () => {
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched += 1;
      return new Response("");
    }) as unknown as typeof fetch;
    let deliver!: (token: string) => void;
    const controller = beginLockedTurn("late-token");
    const settling = runLockedTurnWhenReady({
      assistantId: "late-token",
      controller,
      acquire: () => new Promise<string | null>((resolve) => (deliver = resolve)),
      request: (token) => ({ ...request, assistantId: "late-token", token }),
    });
    stopLockedTurn("late-token");
    expect(await settling).toMatchObject({ stopped: true });
    deliver("token");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetched).toBe(0);
    clearLockedTurn("late-token", controller);
  });
});

describe("an old attempt only cleans up its own state", () => {
  test("old waiter resolving after a retry leaves the new attempt's controller and buffer", async () => {
    // Attempt 1 hangs on its token; the watchdog reaps the row; the user retries.
    let deliverOld!: (token: string) => void;
    const old = beginLockedTurn("row");
    const oldTurn = runLockedTurnWhenReady({
      assistantId: "row",
      controller: old,
      acquire: () => new Promise<string | null>((resolve) => (deliverOld = resolve)),
      request: (token) => ({ ...request, assistantId: "row", token, attemptId: "attempt-1" }),
    });
    const fresh = beginLockedTurn("row"); // attempt 2 on the same row
    expect(old.signal.aborted).toBe(true); // the newer attempt supersedes it
    // Attempt 2 is painting.
    serve([{ t: "delta", v: "new text" }]);
    // The old waiter finally hears back and runs its cleanup.
    deliverOld("token");
    expect(await oldTurn).toMatchObject({ stopped: true });
    clearLockedTurn("row", old);
    expect(isLockedTurnRunning("row")).toBe(true);
    expect(fresh.signal.aborted).toBe(false);
    expect(readLockedTurn("row")).toBeDefined();
    // Attempt 2 runs to its end untouched, then clears its own state.
    const result = await runLockedTurn({ ...request, assistantId: "row", attemptId: "attempt-2" }, fresh);
    expect(result.text).toBe("new text");
    clearLockedTurn("row", fresh);
    expect(readLockedTurn("row")).toBeUndefined();
  });

  test("an old stream still running can't paint into or release the new attempt", async () => {
    const old = beginLockedTurn("row2");
    const fresh = beginLockedTurn("row2");
    serve([{ t: "delta", v: "stale" }, { t: "done", outputTokens: 1, durationMs: 1 }]);
    // Simulate the old attempt's request still being processed.
    const stale = await runLockedTurn({ ...request, assistantId: "row2" }, old);
    expect(stale.text).toBe("");
    expect(readLockedTurn("row2")?.text).toBe("");
    expect(isLockedTurnRunning("row2")).toBe(true);
    clearLockedTurn("row2", fresh);
  });
});

describe("an attempt replaced while it is mid-stream", () => {
  test("the old one paints nothing more and doesn't release the new controller", async () => {
    // A body this test feeds by hand. It ignores the abort signal on
    // purpose, so the old reader keeps receiving lines after it is
    // replaced: only the ownership check stands between it and the buffer.
    let push!: (line: object) => void;
    let end!: () => void;
    globalThis.fetch = (async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          push = (line) => stream.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
          end = () => stream.close();
        },
      });
      return new Response(body);
    }) as unknown as typeof fetch;
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    const old = beginLockedTurn("mid");
    const oldTurn = runLockedTurn({ ...request, assistantId: "mid", attemptId: "attempt-1" }, old);
    await tick();
    push({ t: "delta", v: "old " });
    await tick();
    expect(readLockedTurn("mid")?.text).toBe("old "); // reading the body now

    const fresh = beginLockedTurn("mid"); // the retry replaces it mid-stream
    expect(old.signal.aborted).toBe(true);
    expect(readLockedTurn("mid")?.text).toBe("");

    push({ t: "delta", v: "late" }); // still arriving on the old reader
    await tick();
    expect(readLockedTurn("mid")?.text).toBe(""); // painted nothing more
    end();
    const result = await oldTurn;
    expect(result.text).toBe(""); // hands back nothing it doesn't own
    expect(result.stopped).toBe(true);

    expect(isLockedTurnRunning("mid")).toBe(true); // new controller kept
    expect(fresh.signal.aborted).toBe(false);
    clearLockedTurn("mid", old); // the old attempt's cleanup: a no-op
    expect(isLockedTurnRunning("mid")).toBe(true);
    expect(readLockedTurn("mid")).toBeDefined();
    clearLockedTurn("mid", fresh);
    expect(readLockedTurn("mid")).toBeUndefined();
  });
});

describe("a reply the server never finished is a failure, not a finished reply", () => {
  /** Whatever answers in place of a turn: a crashed action, a proxy's page. */
  function answer(body: string, status: number) {
    globalThis.fetch = (async () => new Response(body, { status })) as unknown as typeof fetch;
  }

  test("a crashed server (500 with its own JSON)", async () => {
    answer('{"code":"InternalServerError","message":"Your request couldn\'t be completed."}', 500);
    const result = await runLockedTurn({ ...request, assistantId: "f1" });
    expect(result).toEqual({ text: "", error: LOCKED_NO_REPLY_MESSAGE });
  });

  test("a proxy's error page (502 with HTML)", async () => {
    answer("<html>\n<h1>502 Bad Gateway</h1>\n</html>\n", 502);
    const result = await runLockedTurn({ ...request, assistantId: "f2" });
    expect(result).toEqual({ text: "", error: LOCKED_NO_REPLY_MESSAGE });
  });

  test("a stream that ends with nothing in it", async () => {
    serve([]);
    const result = await runLockedTurn({ ...request, assistantId: "f3" });
    expect(result).toEqual({ text: "", error: LOCKED_NO_REPLY_MESSAGE });
  });

  test("a stream that ends partway through: the text is kept, and it is not finished", async () => {
    serve([{ t: "delta", v: "Check the door gas" }]);
    const result = await runLockedTurn({ ...request, assistantId: "f4" });
    expect(result).toEqual({ text: "Check the door gas", error: LOCKED_CUT_OFF_MESSAGE });
  });

  test("the server's own refusal keeps its own words", async () => {
    serve([{ t: "error", message: "A locked chat needs a paid plan. Upgrade to use it." }], 402);
    const result = await runLockedTurn({ ...request, assistantId: "f5" });
    expect(result.error).toBe("A locked chat needs a paid plan. Upgrade to use it.");
  });

  test("Stop is still a stop when the stream closes right after it", async () => {
    let end!: () => void;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ t: "delta", v: "Half" })}\n`));
            end = () => stream.close();
          },
        }),
      )) as unknown as typeof fetch;
    const running = runLockedTurn({ ...request, assistantId: "f6" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    stopLockedTurn("f6");
    end();
    expect(await running).toEqual({ text: "Half", stopped: true });
  });
});
