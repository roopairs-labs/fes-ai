import { describe, expect, test } from "bun:test";
import { PoliteHttp, type Transport } from "../src/core/http";
import { parseRobots } from "../src/core/robots";

const allowed = (robots: string, path: string) => parseRobots(robots, "FES-AI-Connectors").isAllowed(path);
const PATH = `/dealers/${"a".repeat(90)}`;

/** How long this takes, in milliseconds. A slow reader takes a second or more for each of these. */
function time(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

describe("a robots.txt is quick to read, whatever is in it", () => {
  test("a rule with many stars", () => {
    const robots = `User-agent: *\nDisallow: /${"*a".repeat(5)}*b`;
    expect(time(() => expect(allowed(robots, PATH)).toBe(true))).toBeLessThan(500);
  });

  test("a long run of # signs", () => {
    const robots = `User-agent: *\n${"#".repeat(200_000)}\u2028\nDisallow: /private`;
    expect(time(() => expect(allowed(robots, "/private")).toBe(false))).toBeLessThan(500);
  });

  test("a long run of blank lines", async () => {
    const page = `<html>${"\n".repeat(50_000)}</html>`;
    const transport: Transport = async (url) => new Response(url.endsWith("/robots.txt") ? page : "list");
    const client = new PoliteHttp({
      transport,
      sleep: async () => {},
      robotsStore: { get: async () => undefined, set: async () => {} },
    });
    const started = performance.now();
    expect(await client.text("https://a.test/list")).toBe("list");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("what a robots.txt says", () => {
  test.each([
    ["/a*c", "/abc/d", true],
    ["/a*c$", "/abc/d", false],
    ["/a*c$", "/abcbc", true],
    ["/ab*bc$", "/abc", false],
    ["/a**c", "/axc", true],
    ["/a*$", "/a/anything", true],
    ["/a$", "/a", true],
    ["/a$", "/ab", false],
    ["*.pdf$", "/list.pdf", true],
    ["*.pdf$", "/list.pdf?page=2", false],
    ["/a*b*c", "/a-c-b", false],
    ["/a.c", "/abc", false],
  ])("Disallow: %s and %s", (rule, path, matches) => {
    expect(allowed(`User-agent: *\nDisallow: ${rule}`, path)).toBe(!matches);
  });

  test("comments, line ends of any kind and spaces around a field change nothing", () => {
    const lines = ["# How to read this site: slowly", "", "  User-agent : *  # everyone", "\tDisallow: /private # staff"];
    for (const end of ["\n", "\r\n", "\r"]) {
      expect(allowed(lines.join(end), "/private")).toBe(false);
      expect(allowed(lines.join(end), "/list")).toBe(true);
    }
  });

  test("one that starts with a comment and blank lines is kept for the next client", async () => {
    const asked: string[] = [];
    const kept = new Map<string, unknown>();
    const transport: Transport = async (url) => {
      asked.push(new URL(url).pathname);
      return new Response(url.endsWith("/robots.txt") ? "# Welcome\n\n  User-agent: *\n  Disallow: /private" : "list");
    };
    const robotsStore = {
      get: async (key: string) => kept.get(key),
      set: async (key: string, value: unknown) => void kept.set(key, value),
    };
    for (let i = 0; i < 2; i++) {
      await new PoliteHttp({ transport, sleep: async () => {}, robotsStore }).text("https://a.test/list");
    }
    expect(asked).toEqual(["/robots.txt", "/list", "/list"]);
  });
});
