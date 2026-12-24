// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import {
  beginLockedTurn,
  isLockedTurnRunning,
  runLockedTurn,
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
