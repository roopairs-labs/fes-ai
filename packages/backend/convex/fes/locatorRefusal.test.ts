/// <reference types="vite/client" />
import type { Transport } from "@fes/connectors";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import schema from "../schema";
import { runLocator } from "./locator";
import { convexLocatorDeps } from "./locatorStore";

const modules = import.meta.glob("/convex/**/*.ts");

/* manufacturer_locator over its real tables while a maker's host turns us away, as Bullseye
   (Pitco and Southbend) did with HTTP 403 on 2026-12-27. The chat gives the tool 45 s, so a
   wait longer than that loses the whole answer, rows from the other sources included. The
   clock is fake: `waitedMs` is what the person would wait, minus the network itself. */

const MAKER_HOST = "wswrapper.bullseyelocations.com";
const ZIP_POINTS: Record<string, { latitude: string; longitude: string }> = {
  "94122": { latitude: "37.7593", longitude: "-122.4836" },
  "94607": { latitude: "37.8045", longitude: "-122.2990" },
};
const CFESA_MEMBER = {
  id: 9001,
  name: "Golden Gate Kitchen Service",
  permalink: "https://cfesa.com/directory/golden-gate-kitchen-service/",
  address: "1200 Irving St, San Francisco, CA 94122, USA",
  latitude: "37.7638",
  longitude: "-122.4700",
};

type Ask = { brand: string; zip: string };

function chat() {
  const t = convexTest(schema, modules);
  const requests: string[] = [];
  let onRequest: (host: string) => void = () => undefined;
  const transport: Transport = async (raw, init) => {
    const url = new URL(raw);
    requests.push(url.host);
    onRequest(url.host);
    init.signal?.throwIfAborted();
    if (url.host === MAKER_HOST) return new Response("Forbidden", { status: 403 });
    if (url.pathname === "/robots.txt") return new Response("", { status: 404 });
    if (url.host === "cfesa.com") return Response.json([CFESA_MEMBER]);
    const place = ZIP_POINTS[url.pathname.split("/").at(-1) ?? ""];
    if (url.host === "api.zippopotam.us" && place) return Response.json({ places: [place] });
    throw new Error(`No answer for ${raw}; tests never touch the network`);
  };

  /** One tool call: a fresh action, as every chat reply gets. */
  const ask = async (input: Ask, signal?: AbortSignal, limit?: AbortSignal) => {
    const startedAt = Date.now();
    const before = requests.length;
    const output = await t.action((ctx) =>
      runLocator(input, {
        ...convexLocatorDeps(ctx),
        transport,
        sleep: async (ms) => void vi.setSystemTime(Date.now() + ms),
        ...(signal ? { signal } : {}),
        ...(limit ? { limit } : {}),
      }),
    );
    return { output, waitedMs: Date.now() - startedAt, requests: requests.slice(before) };
  };

  return { ask, onRequest: (listener: (host: string) => void) => void (onRequest = listener) };
}

const PITCO: Ask = { brand: "Pitco", zip: "94122" };

describe("a maker's locator that turns us away", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  test("the other sources still answer", async () => {
    const { output, waitedMs } = await chat().ask(PITCO);
    expect(output.results.map((row) => row.name)).toEqual(["Golden Gate Kitchen Service"]);
    expect(output.sources.find((source) => source.id === "pitco")?.status).toBe("error");
    expect(waitedMs).toBeLessThan(10_000);
  });

  test("asking again right away answers at once, without asking that host again", async () => {
    const { ask } = chat();
    await ask(PITCO);
    const again = await ask(PITCO);
    expect(again.waitedMs).toBeLessThan(2_000);
    expect(again.requests).not.toContain(MAKER_HOST);
    expect(again.output.results.map((row) => row.name)).toEqual(["Golden Gate Kitchen Service"]);
    expect(again.output.sources.find((source) => source.id === "pitco")?.status).toBe("error");
  });

  test("nor do asks for another place, or for another maker on the same host", async () => {
    const { ask } = chat();
    await ask(PITCO);
    for (const input of [{ ...PITCO, zip: "94607" }, { brand: "Southbend", zip: "94122" }]) {
      const next = await ask(input);
      expect(next.requests).not.toContain(MAKER_HOST);
      expect(next.waitedMs).toBeLessThan(5_000);
      expect(next.output.results).toHaveLength(1);
    }
  });

  test("the host is asked again after an hour", async () => {
    const { ask } = chat();
    await ask(PITCO);
    vi.setSystemTime(Date.now() + 59 * 60_000);
    expect((await ask(PITCO)).requests).not.toContain(MAKER_HOST);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect((await ask(PITCO)).requests).toContain(MAKER_HOST);
  });
});

describe("Stop", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  test("asking again after Stop does not wait for the stopped lookup", async () => {
    const { ask, onRequest } = chat();
    const stop = new AbortController();
    onRequest((host) => {
      if (host === "cfesa.com") stop.abort();
    });
    await expect(ask({ brand: "Hobart", zip: "94122" }, stop.signal)).rejects.toThrow();
    onRequest(() => undefined);
    const again = await ask({ brand: "Hobart", zip: "94122" });
    expect(again.output.results).toHaveLength(1);
    expect(again.waitedMs).toBeLessThan(10_000);
  });
});

describe("a lookup that ran out of time", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  test("asking again does not wait for it", async () => {
    const { ask, onRequest } = chat();
    const limit = new AbortController();
    onRequest((host) => {
      if (host === "cfesa.com") limit.abort();
    });
    const first = await ask({ brand: "Hobart", zip: "94122" }, undefined, limit.signal);
    expect(first.output.sources.find((source) => source.id === "cfesa")?.status).toBe("error");
    onRequest(() => undefined);
    const again = await ask({ brand: "Hobart", zip: "94122" });
    expect(again.output.results).toHaveLength(1);
    expect(again.waitedMs).toBeLessThan(10_000);
  });
});
