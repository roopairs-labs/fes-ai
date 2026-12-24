import { afterEach, describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import {
  AccessEndedError,
  createAccessGate,
  gatedFetch,
  isAccessDenial,
} from "../convex/membership/accessGate";

/* The one access gate every deferred provider call goes through: model
   steps and their retries (through gatedFetch), images, MCP dispatch,
   memory uploads and compaction. A denial is sticky for the life of the
   gate, so no later request can slip through on a stale answer. */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("createAccessGate", () => {
  test("re-checks on every call while allowed (no time-based cache)", async () => {
    let checks = 0;
    const gate = createAccessGate(async () => {
      checks += 1;
      return true;
    });
    expect(await gate.allowed()).toBe(true);
    expect(await gate.allowed()).toBe(true);
    expect(checks).toBe(2);
  });

  test("a denial is sticky: no further checks, onDenied fires once", async () => {
    let allowed = true;
    let checks = 0;
    let denied = 0;
    const gate = createAccessGate(
      async () => {
        checks += 1;
        return allowed;
      },
      { onDenied: () => void denied++ },
    );
    expect(await gate.allowed()).toBe(true);
    allowed = false;
    expect(await gate.allowed()).toBe(false);
    allowed = true;
    expect(await gate.allowed()).toBe(false);
    expect(gate.denied).toBe(true);
    expect(checks).toBe(2);
    expect(denied).toBe(1);
  });

  test("concurrent callers share one in-flight check", async () => {
    let checks = 0;
    let release!: (value: boolean) => void;
    const gate = createAccessGate(() => {
      checks += 1;
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    });
    const both = Promise.all([gate.allowed(), gate.allowed()]);
    release(true);
    expect(await both).toEqual([true, true]);
    expect(checks).toBe(1);
  });

  test("a check that throws is a denial", async () => {
    const gate = createAccessGate(async () => {
      throw new Error("read timed out");
    });
    expect(await gate.allowed()).toBe(false);
    expect(gate.denied).toBe(true);
  });

  test("deny() from elsewhere ends it without a read", async () => {
    let checks = 0;
    let denied = 0;
    const gate = createAccessGate(
      async () => {
        checks += 1;
        return true;
      },
      { onDenied: () => void denied++ },
    );
    gate.deny();
    gate.deny();
    expect(await gate.allowed()).toBe(false);
    expect(checks).toBe(0);
    expect(denied).toBe(1);
  });

  test("an allowed answer that lands after a denial does not count", async () => {
    let release!: (value: boolean) => void;
    const gate = createAccessGate(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const pending = gate.allowed();
    gate.deny();
    release(true);
    expect(await pending).toBe(false);
  });
});

describe("gatedFetch", () => {
  test("checks before every request, including retries, and never sends once denied", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      sent.push(String(input));
      return new Response("ok");
    }) as typeof fetch;
    let allowed = true;
    const gate = createAccessGate(async () => allowed);
    const request = gatedFetch(gate);
    await request("https://openrouter.ai/api/v1/chat/completions");
    await request("https://openrouter.ai/api/v1/chat/completions");
    allowed = false;
    await expect(request("https://openrouter.ai/api/v1/chat/completions")).rejects.toBeInstanceOf(
      AccessEndedError,
    );
    expect(sent).toHaveLength(2);
  });
});

describe("isAccessDenial", () => {
  test("recognizes the gate's error and the coded membership error", () => {
    expect(isAccessDenial(new AccessEndedError())).toBe(true);
    expect(isAccessDenial(new ConvexError({ code: "NOT_A_MEMBER", message: "x" }))).toBe(true);
    expect(isAccessDenial(new ConvexError({ code: "FORBIDDEN", message: "x" }))).toBe(false);
    expect(isAccessDenial(new Error("boom"))).toBe(false);
  });
});
