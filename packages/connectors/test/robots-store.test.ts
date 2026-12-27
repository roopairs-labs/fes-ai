import { describe, expect, test } from "bun:test";
import { RobotsDisallowedError } from "../src/core/errors";
import { PoliteHttp, type Transport } from "../src/core/http";

const HOUR = 60 * 60 * 1_000;

/** Clients that share a store, as two lookups do, and what they ask of one site. */
function site(robots: () => Response) {
  const asked: string[] = [];
  const values = new Map<string, unknown>();
  let clock = 0;
  const transport: Transport = async (url) => {
    const { pathname } = new URL(url);
    asked.push(pathname);
    return pathname === "/robots.txt" ? robots() : new Response("list");
  };
  const robotsStore = {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => void values.set(key, value),
  };
  const sleep = async (ms: number) => void (clock += ms);
  const client = (options = {}) => new PoliteHttp({ transport, now: () => clock, sleep, robotsStore, ...options });
  return { asked, client, pass: (ms: number) => (clock += ms), time: () => clock };
}

describe("robots.txt kept for the next client", () => {
  test("is read once in 24 hours", async () => {
    const { asked, client, pass } = site(() => new Response("User-agent: *\nDisallow: /private"));
    await client().text("https://a.test/list");
    pass(23 * HOUR);
    await client().text("https://a.test/list");
    expect(asked).toEqual(["/robots.txt", "/list", "/list"]);
    pass(HOUR);
    await client().text("https://a.test/list");
    expect(asked.slice(3)).toEqual(["/robots.txt", "/list"]);
  });

  test("is not kept longer by a client that took it over", async () => {
    const { asked, client, pass } = site(() => new Response("User-agent: *"));
    await client().text("https://a.test/list");
    pass(23 * HOUR);
    const second = client();
    await second.text("https://a.test/list");
    pass(HOUR);
    await second.text("https://a.test/list");
    expect(asked).toEqual(["/robots.txt", "/list", "/list", "/robots.txt", "/list"]);
  });

  test("still keeps the next client out of what it disallows", async () => {
    const { asked, client } = site(() => new Response("User-agent: *\nDisallow: /private"));
    await client().text("https://a.test/list");
    await expect(client().text("https://a.test/private")).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(asked).toEqual(["/robots.txt", "/list"]);
  });

  test("still sets the next client's pace", async () => {
    const { client, time } = site(() => new Response("User-agent: *\nCrawl-delay: 10"));
    await client().text("https://a.test/list");
    const second = client();
    await second.text("https://a.test/list");
    const started = time();
    await second.text("https://a.test/list");
    expect(time() - started).toBe(10_000);
  });

  test("a site without one isn't asked for it again", async () => {
    const { asked, client } = site(() => new Response("not found", { status: 404 }));
    await client().text("https://a.test/list");
    await client().text("https://a.test/list");
    expect(asked).toEqual(["/robots.txt", "/list", "/list"]);
  });

  test.each([
    ["a 410", () => new Response("", { status: 410 })],
    ["an empty file", () => new Response("\n")],
    ["a file without rules for us", () => new Response("\uFEFFSitemap: https://a.test/sitemap.xml")],
  ])("%s is an answer too, and isn't asked for again", async (_name, robots) => {
    const { asked, client } = site(robots);
    await client().text("https://a.test/list");
    await client().text("https://a.test/list");
    expect(asked).toEqual(["/robots.txt", "/list", "/list"]);
  });

  test.each([429, 500, 503])("one that answered %i is asked for again", async (status) => {
    let down = true;
    const { asked, client } = site(() => new Response("", { status: down ? status : 404 }));
    await expect(client().text("https://a.test/list")).rejects.toBeInstanceOf(RobotsDisallowedError);
    down = false;
    expect(await client().text("https://a.test/list")).toBe("list");
    expect(asked).toEqual(["/robots.txt", "/robots.txt", "/list"]);
  });

  test.each([
    ["a 403", () => new Response("", { status: 403 })],
    ["a page in its place", () => new Response("<h1>One moment</h1>", { headers: { "content-type": "text/html" } })],
    ["a page in its place, sent as plain text,", () => new Response("Access denied.\nYour request: 18.2f")],
  ])("%s isn't kept, so the site's own rules count as soon as they can be read", async (_name, passing) => {
    let answer: () => Response = passing;
    const { asked, client } = site(() => answer());
    await client().text("https://a.test/list");
    answer = () => new Response("User-agent: *\nDisallow: /list");
    await expect(client().text("https://a.test/list")).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(asked).toEqual(["/robots.txt", "/list", "/robots.txt"]);
  });

  test("each site has its own", async () => {
    const { asked, client } = site(() => new Response("User-agent: *"));
    await client().text("https://a.test/list");
    await client().text("https://b.test/list");
    expect(asked).toEqual(["/robots.txt", "/list", "/robots.txt", "/list"]);
  });

  test("a store that fails costs a request, not the lookup", async () => {
    const fail = async () => {
      throw new Error("down");
    };
    const { asked, client } = site(() => new Response("User-agent: *"));
    expect(await client({ robotsStore: { get: fail, set: fail } }).text("https://a.test/list")).toBe("list");
    expect(asked).toEqual(["/robots.txt", "/list"]);
  });
});
