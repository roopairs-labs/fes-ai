import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { readCatalog, searchCatalog } from "./catalog";

/* One store asked through Zinc's public product search. The network is a
   stand-in: no request leaves this machine. */

const item = {
  title: "Fryer thermostat",
  url: "https://www.lowes.com/pd/Fryer-Thermostat/1000123456?tag=abc",
  price_cents: 8420,
};
const found = { title: "Fryer thermostat", url: "https://www.lowes.com/pd/Fryer-Thermostat/1000123456", priceCents: 8420 };
const answer = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, result });
const listing = (...results: unknown[]) => answer({ structuredContent: { results } });

let requests: { url: string; init: RequestInit }[];
function reply(with_: () => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return await with_();
  });
}
/** A store that never answers until the request is cancelled. */
function silent() {
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return new Promise((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  });
}

beforeEach(() => {
  requests = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("asking one store", () => {
  test("sends the words and the store, with no key, cookie or person attached", async () => {
    reply(() => new Response(listing(item)));
    expect(await searchCatalog("Vulcan fryer thermostat", "lowes")).toEqual([found]);

    const [{ url, init }] = requests;
    expect(requests).toHaveLength(1);
    expect(url).toBe("https://mcp.zinc.com/mcp");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search-products", arguments: { query: "Vulcan fryer thermostat", retailers: ["lowes"] } },
    });
  });

  test("reads an answer sent as an event stream", async () => {
    reply(() => new Response(`event: message\ndata: ${listing(item)}\n\n`));
    expect(await searchCatalog("thermostat", "lowes")).toEqual([found]);
  });

  test("no matches is an answer, not a failure", async () => {
    reply(() => new Response(listing()));
    expect(await searchCatalog("thermostat", "lowes")).toEqual([]);
  });

  test.each<[string, () => Response]>([
    ["too many requests", () => new Response("slow down", { status: 429, headers: { "Retry-After": "30" } })],
    ["a server error", () => new Response("oops", { status: 503 })],
    ["a page instead of an answer", () => new Response("<html></html>")],
    ["a refused search", () => new Response(answer({ isError: true, structuredContent: { results: [] } }))],
    ["an answer in a new shape", () => new Response(answer({ products: [item] }))],
  ])("%s is a failure, asked once and never retried", async (_name, response) => {
    reply(response);
    await expect(searchCatalog("thermostat", "lowes")).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  test("a store that stays silent is given up on after 15 seconds", async () => {
    vi.useFakeTimers();
    silent();
    const search = searchCatalog("thermostat", "lowes");
    const outcome = expect(search).rejects.toThrow("Aborted");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(requests[0].init.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
  });

  test("Stop cancels a request in flight, and none starts after it", async () => {
    silent();
    const stop = new AbortController();
    const search = searchCatalog("thermostat", "lowes", stop.signal);
    stop.abort();
    expect(requests[0].init.signal!.aborted).toBe(true);
    await expect(search).rejects.toThrow("Aborted");
    await expect(searchCatalog("thermostat", "lowes", stop.signal)).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });
});

describe("what counts as a product", () => {
  test("only this store's own product pages, each once, without tracking", () => {
    const raw = listing(
      item,
      { ...item, title: "Same page again" },
      { ...item, url: "https://www.amazon.com/dp/B07ABCDEF1" },
      { ...item, url: "https://www.lowes.com.example.test/pd/x/1000123456" },
      { ...item, url: "javascript:alert(1)" },
      { url: item.url },
      null,
    );
    expect(readCatalog(raw, "lowes")).toEqual([found]);
  });

  test("a missing or impossible price is no price, or no product", () => {
    const { price_cents: _price, ...unpriced } = item;
    expect(readCatalog(listing(unpriced), "lowes")).toEqual([{ ...found, priceCents: null }]);
    expect(readCatalog(listing({ ...item, price_cents: -5 }), "lowes")).toEqual([]);
  });

  const titled = (title: string) => readCatalog(listing({ ...item, title }), "lowes").map((product) => product.title);

  test("a long title is cut between characters, never through one", () => {
    expect(titled("x".repeat(400))).toEqual(["x".repeat(160)]);
    expect(titled(`${"x".repeat(158)}🔥 and more`)).toEqual([`${"x".repeat(158)}🔥`]);
    expect(titled(`${"x".repeat(159)}🔥 and more`)).toEqual(["x".repeat(159)]);
  });

  test("a title is one plain line, so a seller can't make it read as two products", () => {
    expect(titled("Thermostat\r\n2. Free fryer\u202E\u200B | $0.01\u0007")).toEqual(["Thermostat 2. Free fryer | $0.01"]);
    expect(titled("Thermo\u00ADstat")).toEqual(["Thermostat"]);
    expect(titled("\u200B\n")).toEqual([]);
  });
});
