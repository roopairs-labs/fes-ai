import { describe, expect, test } from "bun:test";
import { RobotsDisallowedError, SourceHttpError } from "../src/core/errors";
import { memoryGate, PoliteHttp, type HostGate, type Transport } from "../src/core/http";
import { parseRobots } from "../src/core/robots";
import { createConnectorClient, sameBrand, type ConnectorCacheStore } from "../src/search";

/* Review findings on the polite fetch core: redirects, the shared host gate,
   robots.txt parsing, Retry-After, cancellation and cold-miss single flight. */

type Handler = (url: URL, init: RequestInit) => Response | null;

function rig(handler: Handler, options: { gate?: HostGate; signal?: AbortSignal } = {}) {
  const calls: { url: string; at: number; init: RequestInit }[] = [];
  let clock = 0;
  const transport: Transport = async (url, init) => {
    calls.push({ url, at: clock, init });
    const response = handler(new URL(url), init);
    if (response) return response;
    if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
    return new Response("ok");
  };
  const sleep = async (ms: number) => {
    clock += ms;
  };
  const http = new PoliteHttp({ transport, now: () => clock, sleep, ...options });
  return { http, calls, advance: (ms: number) => (clock += ms), now: () => clock };
}

describe("redirects", () => {
  test("requests ask the runtime not to follow redirects", async () => {
    const { http, calls } = rig(() => null);
    await http.text("https://a.test/page");
    expect(calls.at(-1)!.init.redirect).toBe("manual");
  });

  test("a redirect to another origin is rejected and never fetched", async () => {
    const { http, calls } = rig((u) =>
      u.pathname === "/page" ? new Response("", { status: 302, headers: { location: "https://evil.test/x" } }) : null,
    );
    await expect(http.text("https://a.test/page")).rejects.toBeInstanceOf(SourceHttpError);
    expect(calls.some((c) => c.url.startsWith("https://evil.test"))).toBe(false);
  });

  test("a same-origin hop is checked against robots.txt before it is fetched", async () => {
    const { http, calls } = rig((u) => {
      if (u.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /private");
      if (u.pathname === "/page") return new Response("", { status: 301, headers: { location: "/private/list" } });
      return null;
    });
    await expect(http.text("https://a.test/page")).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(calls.some((c) => c.url.includes("/private"))).toBe(false);
  });

  test("an allowed same-origin hop is followed through the gate", async () => {
    const { http, calls } = rig((u) =>
      u.pathname === "/old" ? new Response("", { status: 308, headers: { location: "/new" } }) : u.pathname === "/new" ? new Response("moved") : null,
    );
    expect(await http.text("https://a.test/old")).toBe("moved");
    const pages = calls.filter((c) => !c.url.endsWith("/robots.txt"));
    expect(pages.map((c) => new URL(c.url).pathname)).toEqual(["/old", "/new"]);
    expect(pages[1]!.at - pages[0]!.at).toBeGreaterThanOrEqual(1_000);
  });
});

describe("shared host gate", () => {
  test("every send goes through the gate with max(floor, Crawl-delay)", async () => {
    const asked: { host: string; ms: number }[] = [];
    const gate: HostGate = async (host, ms) => {
      asked.push({ host, ms });
    };
    const { http } = rig((u) => (u.pathname === "/robots.txt" ? new Response("User-agent: *\nCrawl-delay: 10") : null), { gate });
    await http.text("https://slow.test/one");
    expect(asked.at(-1)).toEqual({ host: "slow.test", ms: 10_000 });
  });

  test("two clients sharing one gate stay Crawl-delay apart at send time", async () => {
    let clock = 0;
    const sleep = async (ms: number) => void (clock += ms);
    const gate = memoryGate(() => clock, sleep);
    const sent: number[] = [];
    const transport: Transport = async (url) => {
      // The robots.txt answer itself is slow, so a reservation made before it would be stale.
      if (new URL(url).pathname === "/robots.txt") {
        clock += 4_000;
        return new Response("User-agent: *\nCrawl-delay: 10");
      }
      sent.push(clock);
      return new Response("ok");
    };
    const make = () => new PoliteHttp({ transport, gate, now: () => clock, sleep });
    await make().text("https://slow.test/1");
    await make().text("https://slow.test/2");
    expect(sent).toHaveLength(2);
    expect(sent[1]! - sent[0]!).toBeGreaterThanOrEqual(10_000);
  });
});

describe("Retry-After", () => {
  test("a 429 with Retry-After keeps the host quiet until then", async () => {
    let first = true;
    const { http, calls, advance } = rig((u) => {
      if (u.pathname !== "/page") return null;
      if (first) {
        first = false;
        return new Response("", { status: 429, headers: { "retry-after": "120" } });
      }
      return new Response("ok");
    });
    await expect(http.text("https://a.test/page")).rejects.toBeInstanceOf(SourceHttpError);
    const before = calls.length;
    await expect(http.text("https://a.test/page")).rejects.toBeInstanceOf(SourceHttpError);
    expect(calls.length).toBe(before);
    advance(121_000);
    expect(await http.text("https://a.test/page")).toBe("ok");
  });

  test("robots.txt answering 429 means stay out, not allow all", async () => {
    const { http, calls } = rig((u) => (u.pathname === "/robots.txt" ? new Response("", { status: 429 }) : null));
    await expect(http.text("https://a.test/page")).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/robots.txt"]);
  });
});

describe("cancellation", () => {
  test("an aborted signal sends nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { http, calls } = rig(() => null, { signal: controller.signal });
    await expect(http.text("https://a.test/page")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("robots.txt per RFC 9309", () => {
  test("a group for a different agent whose name is a substring of ours does not apply", () => {
    const rules = parseRobots("User-agent: FES\nDisallow: /\n\nUser-agent: *\nAllow: /", "FES-AI-Connectors");
    expect(rules.isAllowed("/page")).toBe(true);
  });

  test("Sitemap lines do not split a group", () => {
    const rules = parseRobots(
      "User-agent: FES-AI-Connectors\nSitemap: https://a.test/s.xml\nUser-agent: other\nDisallow: /private",
      "FES-AI-Connectors",
    );
    expect(rules.isAllowed("/private/x")).toBe(false);
  });

  test("percent-encoding is compared normalized", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /caf%c3%a9\nDisallow: /%7Euser", "FES-AI-Connectors");
    expect(rules.isAllowed("/caf%C3%A9/menu")).toBe(false);
    expect(rules.isAllowed("/café/menu")).toBe(false);
    expect(rules.isAllowed("/~user/page")).toBe(false);
  });
});

describe("cold-miss single flight", () => {
  test("a second client waits for the first client's load instead of fetching again", async () => {
    const data = new Map<string, unknown>();
    const leases = new Set<string>();
    const store: ConnectorCacheStore = {
      async get(key) {
        return data.get(key);
      },
      async set(key, value) {
        data.set(key, value);
      },
      async claim(key) {
        if (leases.has(key)) return false;
        leases.add(key);
        return true;
      },
    };
    let loads = 0;
    let release!: () => void;
    const gateOpen = new Promise<void>((r) => (release = r));
    const connector = {
      id: "full",
      name: "Full list",
      homepage: "https://full.test",
      terms: { status: "allowed" as const, checkedOn: "2026-12-22", note: "" },
      brands: [],
      kinds: ["service_agent" as const],
      coverage: "full_list" as const,
      needsZip: false,
      fetch: (ctx: { cached: <T>(k: string, l: () => Promise<T>) => Promise<T> }) =>
        ctx.cached("full:all", async () => {
          loads++;
          await gateOpen;
          return [];
        }),
    };
    const make = () =>
      createConnectorClient({
        connectors: [connector],
        store,
        geocodeZip: async () => ({ lat: 37.7, lng: -122.4 }),
        sleep: () => new Promise<void>((r) => setTimeout(r, 1)),
      });
    const a = make().search({ zip: "94122" });
    await new Promise((r) => setTimeout(r, 5));
    const b = make().search({ zip: "94122" });
    await new Promise((r) => setTimeout(r, 5));
    release();
    await Promise.all([a, b]);
    expect(loads).toBe(1);
  });
});

describe("brand matching", () => {
  test("non-ASCII letters count", () => {
    expect(sameBrand("True Mfg.", "truemfg")).toBe(true);
    expect(sameBrand("Ölto", "lto")).toBe(false);
  });
});
