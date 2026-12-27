import { describe, expect, test } from "bun:test";
import { SourceHttpError } from "../src/core/errors";
import { memoryGate, PoliteHttp, type HostGate, type Transport } from "../src/core/http";
import { throughStore, type ConnectorCacheStore } from "../src/search";

/* A host that turns us away, and loads that fail while other callers wait on them. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Values and claims as the chat's shared tables keep them: a claim lasts a minute unless given back. */
function world() {
  let clock = 0;
  const data = new Map<string, unknown>();
  const claims = new Map<string, number>();
  const store: ConnectorCacheStore = {
    get: async (key) => data.get(key),
    set: async (key, value) => void data.set(key, value),
    claim: async (key) => {
      if ((claims.get(key) ?? 0) > clock) return false;
      claims.set(key, clock + MINUTE);
      return true;
    },
    release: async (key) => void claims.delete(key),
  };
  const now = () => clock;
  const sleep = async (ms: number) => void (clock += ms);
  return { store, data, now, sleep, advance: (ms: number) => void (clock += ms) };
}

function site(answers: Record<string, () => Response>) {
  const calls: string[] = [];
  const transport: Transport = async (raw) => {
    const url = new URL(raw);
    calls.push(url.pathname);
    const answer = answers[url.pathname];
    return answer ? answer() : new Response("", { status: 404 });
  };
  return { calls, transport };
}

const statusOf = async (request: Promise<string>) => {
  const error = await request.catch((e: unknown) => e);
  return error instanceof SourceHttpError ? error.status : error;
};

describe("a host that turns us away", () => {
  const pauses: Array<[status: number, ms: number, words: string]> = [
    [401, HOUR, "an hour"],
    [403, HOUR, "an hour"],
    [451, HOUR, "an hour"],
    [429, MINUTE, "a minute"],
  ];
  for (const [status, pause, words] of pauses) {
    test(`HTTP ${status} leaves it alone for ${words}`, async () => {
      const { now, sleep, advance } = world();
      const { calls, transport } = site({ "/list": () => new Response("no", { status }) });
      const http = new PoliteHttp({ transport, now, sleep });
      expect(await statusOf(http.text("https://a.test/list"))).toBe(status);
      const sent = calls.length;
      advance(pause - 1_000);
      expect(await statusOf(http.text("https://a.test/list"))).toBe(status);
      expect(calls).toHaveLength(sent);
      advance(1_000);
      expect(await statusOf(http.text("https://a.test/list"))).toBe(status);
      expect(calls.length).toBeGreaterThan(sent);
    });
  }

  test("clients that share a store leave it alone together, robots.txt included", async () => {
    const { store, now, sleep } = world();
    const { calls, transport } = site({ "/list": () => new Response("no", { status: 403 }) });
    const client = () => new PoliteHttp({ transport, now, sleep, store });
    await statusOf(client().text("https://a.test/list"));
    expect(calls).toEqual(["/robots.txt", "/list"]);
    expect(await statusOf(client().text("https://a.test/other"))).toBe(403);
    expect(calls).toEqual(["/robots.txt", "/list"]);
  });

  test("a client waiting its turn sends nothing once another has been turned away", async () => {
    const { store, now, sleep } = world();
    const { calls, transport } = site({ "/list": () => new Response("no", { status: 403 }) });
    // Each wait lets the other client's answer land first, as a real one would.
    const gate = memoryGate(now, async (ms) => {
      await sleep(ms);
      await new Promise((resolve) => setTimeout(resolve, 1));
    });
    const ask = () => statusOf(new PoliteHttp({ transport, now, sleep, store, gate }).text("https://a.test/list"));
    expect(await Promise.all([ask(), ask()])).toEqual([403, 403]);
    expect(calls.filter((path) => path === "/list")).toHaveLength(1);
  });

  test("a shorter refusal does not cut a longer one short", async () => {
    const { store, now, sleep, advance } = world();
    let sent = 0;
    // Both requests are on their way before either is refused; the longer refusal lands first.
    const transport: Transport = async (raw) => {
      if (raw.endsWith("/robots.txt")) return new Response("", { status: 404 });
      const second = ++sent === 2;
      while (sent < 2) await new Promise((resolve) => setTimeout(resolve, 1));
      if (second) await new Promise((resolve) => setTimeout(resolve, 5));
      return new Response("", { status: 429, headers: second ? {} : { "retry-after": "7200" } });
    };
    const ask = () => statusOf(new PoliteHttp({ transport, now, sleep, store }).text("https://a.test/list"));
    await Promise.all([ask(), ask()]);
    advance(2 * HOUR - MINUTE);
    expect(await ask()).toBe(429);
    expect(sent).toBe(2);
  });

  test("a busy host that only keeps another site's robots.txt is the one left alone", async () => {
    const { store, now, sleep } = world();
    const asked: string[] = [];
    const transport: Transport = async (raw) => {
      asked.push(raw);
      return raw === "https://a.test/robots.txt"
        ? new Response("", { status: 301, headers: { location: "https://b.test/robots.txt" } })
        : new Response("", { status: 429 });
    };
    const ask = (url: string) => statusOf(new PoliteHttp({ transport, now, sleep, store }).text(url));
    await ask("https://a.test/list");
    expect(asked).toEqual(["https://a.test/robots.txt", "https://b.test/robots.txt"]);
    expect(await ask("https://b.test/list")).toBe(429);
    expect(asked).toHaveLength(2);
  });

  test("Retry-After sets the time instead of the hour, and other hosts are not held up", async () => {
    const { store, now, sleep, advance } = world();
    let busy = true;
    const { calls, transport } = site({
      "/list": () => (busy ? new Response("", { status: 503, headers: { "retry-after": "120" } }) : new Response("ok")),
    });
    const client = () => new PoliteHttp({ transport, now, sleep, store });
    await statusOf(client().text("https://a.test/list"));
    busy = false;
    const sent = calls.length;
    expect(await statusOf(client().text("https://a.test/list"))).toBe(503);
    expect(calls).toHaveLength(sent);
    expect(await client().text("https://b.test/list")).toBe("ok");
    advance(121_000);
    expect(await client().text("https://a.test/list")).toBe("ok");
  });

  test("a plain server error is not a refusal: the next ask tries again", async () => {
    const { store, now, sleep } = world();
    let down = true;
    const { transport } = site({ "/list": () => new Response("ok", { status: down ? 500 : 200 }) });
    const client = () => new PoliteHttp({ transport, now, sleep, store });
    expect(await statusOf(client().text("https://a.test/list"))).toBe(500);
    down = false;
    expect(await client().text("https://a.test/list")).toBe("ok");
  });

  test("robots.txt answering 403 means no rules (RFC 9309), not a refusal", async () => {
    const { store, now, sleep } = world();
    const { transport } = site({
      "/robots.txt": () => new Response("no", { status: 403 }),
      "/list": () => new Response("ok"),
    });
    const client = () => new PoliteHttp({ transport, now, sleep, store });
    expect(await client().text("https://a.test/list")).toBe("ok");
    expect(await client().text("https://a.test/list")).toBe("ok");
  });

  test("a store that is down does not stop requests", async () => {
    const { now, sleep } = world();
    const fail = async () => {
      throw new Error("down");
    };
    const { transport } = site({ "/list": () => new Response("ok") });
    const http = new PoliteHttp({ transport, now, sleep, store: { get: fail, set: fail } });
    expect(await http.text("https://a.test/list")).toBe("ok");
  });
});

test("Stop ends a wait for a host's turn at once", async () => {
  const { now, sleep } = world();
  const { calls, transport } = site({ "/list": () => new Response("ok") });
  const stop = new AbortController();
  const gate = () => new Promise<void>(() => undefined);
  const request = new PoliteHttp({ transport, now, sleep, gate, signal: stop.signal }).text("https://a.test/list");
  setTimeout(() => stop.abort(new Error("stopped")), 1);
  const stillWaiting = new Promise((resolve) => setTimeout(resolve, 200, "still waiting"));
  expect(await Promise.race([request.catch((error: Error) => error.message), stillWaiting])).toBe("stopped");
  expect(calls).toEqual([]);
});

/* An unhandled rejection ends a Convex action before it can give its claims back. Bun fails the test for one. */
test("Stop just before asking for a host's turn leaves no rejection unhandled", async () => {
  const { now, sleep } = world();
  const { calls, transport } = site({ "/list": () => new Response("ok") });
  const stop = new AbortController();
  const store = { get: async () => stop.abort(new Error("stopped")), set: async () => undefined };
  const gate: HostGate = async (_host, _intervalMs, signal) => signal?.throwIfAborted();
  const http = new PoliteHttp({ transport, now, sleep, store, gate, signal: stop.signal });
  await expect(http.text("https://a.test/list")).rejects.toThrow("stopped");
  await new Promise((resolve) => setTimeout(resolve, 1));
  expect(calls).toEqual([]);
});

describe("one load at a time", () => {
  test("a load that fails gives its claim back, so the next caller loads at once", async () => {
    const { store, now, sleep } = world();
    const failing = throughStore(store, "k", async () => Promise.reject(new Error("refused")), { sleep, now });
    await expect(failing).rejects.toThrow("refused");
    expect(await throughStore(store, "k", async () => "loaded", { sleep, now })).toBe("loaded");
    expect(now()).toBe(0);
  });

  test("a caller already waiting takes over as soon as the first load fails", async () => {
    const { store, now, sleep } = world();
    let fail!: (reason: Error) => void;
    const first = throughStore(store, "k", () => new Promise<string>((_, reject) => (fail = reject)), { sleep, now });
    let polls = 0;
    const second = throughStore(store, "k", async () => "mine", {
      now,
      sleep: async (ms) => {
        await sleep(ms);
        if (++polls === 3) {
          fail(new Error("refused"));
          await first.catch(() => undefined);
        }
      },
    });
    expect(await second).toBe("mine");
    expect(now()).toBe(3_000);
  });

  test("a value not worth reusing is returned but not stored, and holds nobody up", async () => {
    const { store, data, now, sleep } = world();
    const ask = (complete: boolean) =>
      throughStore(store, "k", async () => ({ complete }), { sleep, now }, (value) => value.complete);
    expect(await ask(false)).toEqual({ complete: false });
    expect(data.has("k")).toBe(false);
    expect(await ask(true)).toEqual({ complete: true });
    expect(await ask(false)).toEqual({ complete: true });
    expect(now()).toBe(0);
  });
});
