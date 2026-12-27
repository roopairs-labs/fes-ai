import { describe, expect, test } from "bun:test";
import { RobotsDisallowedError, SourceHttpError } from "../src/core/errors";
import { PoliteHttp, USER_AGENT, type Transport } from "../src/core/http";
import { parseRobots } from "../src/core/robots";

function harness(robots: Record<string, string>) {
  const calls: string[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  const transport: Transport = async (url, init) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname === "/robots.txt")
      return robots[u.host] ? new Response(robots[u.host]) : new Response("", { status: 404 });
    if (u.pathname === "/fail") return new Response("", { status: 503 });
    return new Response(new Headers(init.headers).get("user-agent") ?? "");
  };
  const http = new PoliteHttp({
    transport,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });
  return { http, calls, sleeps };
}

describe("PoliteHttp", () => {
  test("names FES AI with a contact URL in the User-Agent", async () => {
    const { http } = harness({});
    const ua = await http.text("https://a.test/page");
    expect(ua).toBe(USER_AGENT);
    expect(ua).toMatch(/FES-AI.*https:\/\//);
  });

  test("never requests a path robots.txt disallows", async () => {
    const { http, calls } = harness({ "a.test": "User-agent: *\nDisallow: /private" });
    await expect(http.text("https://a.test/private/list")).rejects.toBeInstanceOf(
      RobotsDisallowedError,
    );
    expect(calls).toEqual(["https://a.test/robots.txt"]);
  });

  test("reads robots.txt once per host", async () => {
    const { http, calls } = harness({});
    await http.text("https://a.test/one");
    await http.text("https://a.test/two");
    await http.text("https://b.test/one");
    expect(calls.filter((c) => c.endsWith("/robots.txt"))).toEqual([
      "https://a.test/robots.txt",
      "https://b.test/robots.txt",
    ]);
  });

  test("spaces requests to one host by at least a second", async () => {
    const { http, sleeps } = harness({});
    await http.text("https://a.test/one");
    await http.text("https://a.test/two");
    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps.every((ms) => ms >= 1000)).toBe(true);
  });

  test("a longer Crawl-delay wins over the one-second floor", async () => {
    const { http, sleeps } = harness({ "slow.test": "Crawl-delay: 10\nUser-agent: *\nDisallow:" });
    await http.text("https://slow.test/one");
    await http.text("https://slow.test/two");
    expect(sleeps.at(-1)).toBe(10_000);
  });

  test("a letter that arrives in two pieces stays whole", async () => {
    const bytes = new TextEncoder().encode("Café Équipement");
    const pieces = Array.from(bytes, (_, i) => bytes.slice(i, i + 1));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const piece = pieces.shift();
        if (piece) controller.enqueue(piece);
        else controller.close();
      },
    });
    const transport: Transport = async (url) =>
      url.endsWith("/robots.txt") ? new Response("", { status: 404 }) : new Response(body);
    const http = new PoliteHttp({ transport, sleep: async () => {} });
    expect(await http.text("https://a.test/list")).toBe("Café Équipement");
  });

  test("Stop ends a request that is still waiting for its answer", async () => {
    const stop = new AbortController();
    const transport: Transport = async (url, { signal }) => {
      if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
      stop.abort(new Error("The person pressed Stop."));
      signal?.throwIfAborted();
      return new Response("[]");
    };
    const http = new PoliteHttp({ transport, sleep: async () => {}, signal: stop.signal });
    await expect(http.text("https://a.test/list")).rejects.toThrow("The person pressed Stop.");
  });

  test("HTTP errors never echo a key from the URL", async () => {
    const { http } = harness({});
    const error = await http
      .text("https://a.test/fail?ApiKey=abc123&zip=1")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceHttpError);
    expect(String((error as Error).message)).not.toContain("abc123");
  });
});

describe("parseRobots", () => {
  test("the longest matching rule decides", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php",
      "FES-AI-Connectors",
    );
    expect(rules.isAllowed("/wp-admin/admin-ajax.php?action=store_search")).toBe(true);
    expect(rules.isAllowed("/wp-admin/options.php")).toBe(false);
  });

  test("an end anchor only matches the exact path", () => {
    const rules = parseRobots("User-agent: *\nDisallow: */search$", "FES-AI-Connectors");
    expect(rules.isAllowed("/find-authorized-service/search")).toBe(false);
    expect(rules.isAllowed("/find-authorized-service/search-tips")).toBe(true);
  });

  test("a group naming our agent replaces the * group", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: FES-AI-Connectors\nAllow: /",
      "FES-AI-Connectors",
    );
    expect(rules.isAllowed("/anything")).toBe(true);
  });
});
