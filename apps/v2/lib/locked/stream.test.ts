// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import { runLockedTurn } from "./stream";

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
