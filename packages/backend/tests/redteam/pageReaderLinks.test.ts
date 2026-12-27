import { afterEach, describe, expect, test } from "bun:test";

import { createWebFetchTool } from "../../convex/inference/webFetch";
import { linkMatcher, linksInText } from "../../convex/inference/webLinks";

/* The page reader opens only the links it is given (convex/inference/
   webLinks.ts lists them for a chat; convex/chat/pageReaderLinks.test.ts
   covers that list and the whole turn). Exa is faked; nothing touches the
   network. */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Execute = (input: unknown, options: { toolCallId: string; messages: unknown[] }) => Promise<string>;

/** Reads "asked" in a chat whose known links are "known". */
async function read(known: string[], asked: string[]) {
  const opened: string[][] = [];
  const reported: { sources: number; items: { url: string }[] }[] = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { urls } = JSON.parse(String(init?.body)) as { urls: string[] };
    opened.push(urls);
    return Response.json({ results: urls.map((url) => ({ url, title: "A page", text: `Text of ${url}` })) });
  }) as typeof fetch;
  const tool = createWebFetchTool({
    apiKey: "test-key",
    links: async () => known,
    onFetch: async (result) => {
      reported.push(result);
    },
  });
  const text = await (tool.execute as unknown as Execute)({ urls: asked }, { toolCallId: "c1", messages: [] });
  return { opened, reported, text };
}

describe("reading pages", () => {
  test("a known link is read and reported", async () => {
    const { opened, reported, text } = await read(["https://example.com/a"], ["https://example.com/a"]);
    expect(opened).toEqual([["https://example.com/a"]]);
    expect(reported).toMatchObject([{ sources: 1, items: [{ url: "https://example.com/a" }] }]);
    expect(text).toContain("Text of https://example.com/a");
  });

  test("a link nobody supplied is left alone, and the ones that were still open", async () => {
    const { opened, reported, text } = await read(
      ["https://example.com/a"],
      ["https://example.org/b?x=1", "https://example.com/a"],
    );
    expect(opened).toEqual([["https://example.com/a"]]);
    expect(reported).toMatchObject([{ sources: 1 }]);
    expect(text).toContain("[1] https://example.org/b?x=1\nURL: https://example.org/b?x=1\nError: Not opened.");
    expect(text).toContain("Text of https://example.com/a");
  });

  test("with nothing to open no request leaves, and the step still reports", async () => {
    const { opened, reported, text } = await read([], ["https://example.org/b"]);
    expect(opened).toEqual([]);
    expect(reported).toMatchObject([{ sources: 0, items: [] }]);
    expect(text).toContain("Ask them to paste it");
  });

  test.each([
    ["https://localhost/admin"],
    ["https://127.0.0.1/"],
    ["https://169.254.169.254/latest/meta-data/"],
    ["https://[::1]/"],
    ["https://printer.local/"],
  ])("an internal address stays closed even when the person wrote it: %s", async (link) => {
    const { opened, text } = await read([link], [link]);
    expect(opened).toEqual([]);
    expect(text).toContain("That host isn't allowed.");
  });

  test("no more than five pages are read at once", async () => {
    const links = Array.from({ length: 7 }, (_, i) => `https://example.com/${i}`);
    const { opened } = await read(links, links);
    expect(opened).toEqual([links.slice(0, 5)]);
  });
});

describe("the same page in another spelling opens as the person wrote it", () => {
  test.each([
    ["https://www.example.com/a", "https://example.com/a"],
    ["https://example.com/a", "https://www.example.com/a/"],
    ["https://example.com/a", "HTTPS://EXAMPLE.com/a#section-2"],
    ["https://example.com/a?b=1&c=2", "https://example.com/a?b=1&c=2"],
    ["https://example.com/a", "example.com/a"],
  ])("%s, asked for as %s", (known, asked) => {
    expect(linkMatcher([known])(asked)).toBe(known);
  });

  test("a plain http link is read over https", () => {
    expect(linkMatcher(["http://example.com/a"])("http://example.com/a")).toBe("https://example.com/a");
  });
});

describe("a different page is not the same link", () => {
  test.each([
    ["another path", "https://example.com/b"],
    ["a longer path", "https://example.com/a/b"],
    ["an added query", "https://example.com/a?x=1"],
    ["the site's home page", "https://example.com/"],
    ["a subdomain", "https://files.example.com/a"],
    ["another port", "https://example.com:8443/a"],
    ["a longer host name", "https://example.com.example.org/a"],
    ["another host after an @", "https://example.com@example.org/a"],
    ["another kind of address", "javascript:alert(1)"],
    ["not an address", "the ice machine guide"],
    ["nothing", ""],
  ])("%s", (_what, asked) => {
    expect(linkMatcher(["https://example.com/a"])(asked)).toBeNull();
  });
});

describe("links written in a message", () => {
  test.each([
    ["Read https://example.com/guide.", "https://example.com/guide"],
    ["Is it https://example.com/guide?", "https://example.com/guide"],
    ["(see https://example.com/wiki/Fryer_(gas)).", "https://example.com/wiki/Fryer_(gas)"],
    ["the [manual](https://example.com/manual.pdf), please", "https://example.com/manual.pdf"],
    ["[https://example.com/a](https://example.com/a)", "https://example.com/a"],
    ["<https://example.com/a>", "https://example.com/a"],
    ["\"https://example.com/a\"", "https://example.com/a"],
    ["https://example.com/a,https://example.com/b and more", "https://example.com/a,https://example.com/b"],
    ["go to www.example.com/support", "https://www.example.com/support"],
    ["go to example.com/support!", "https://example.com/support"],
    ["what does example.com say?", "https://example.com/"],
    ["https://example.com/caf\u00e9", "https://example.com/caf%C3%A9"],
  ])("%s", (message, link) => {
    expect(linkMatcher(linksInText(message))(link)).toBe(link);
  });

  test.each([
    ["mail me at ann@example.com", "https://example.com/"],
    ["it reads 41.5 degrees, e.g. too warm", "https://41.5/"],
    ["https://example.com/a", "https://example.com/"],
  ])("%s does not name %s", (message, link) => {
    expect(linkMatcher(linksInText(message))(link)).toBeNull();
  });

  test.each([
    ["a bracket in a query", "https://shop.example.com/parts?filter[brand]=Hobart"],
    ["braces", "https://shop.example.com/a{b}c"],
    ["a pipe", "https://shop.example.com/a|b"],
    ["an apostrophe", "https://shop.example.com/o'brien"],
    ["a dash from another language", "https://example.com/wiki/Michelson–Morley"],
    ["another link inside it", "https://archive.example.com/2020/https://example.com/page"],
  ])("a pasted link with %s is kept whole", (_what, link) => {
    expect(linkMatcher(linksInText(`please read ${link} thanks`))(link)).toBe(new URL(link).href);
  });

  test.each([
    ["curly quotes", "“https://example.com/guide”"],
    ["a long dash", "https://example.com/guide—then call them"],
    ["Chinese punctuation", "链接：https://example.com/guide。"],
    ["an invisible space", "https://example.com/guide\u200bthen more"],
    ["curly quotes and no https", "“example.com/guide”"],
  ])("a link with %s right against it is read", (_what, message) => {
    expect(linkMatcher(linksInText(message))("https://example.com/guide")).toBe("https://example.com/guide");
  });

  test("links joined without a space are both read", () => {
    const open = linkMatcher(linksInText("https://a.example.com/x,https://b.example.com/y"));
    expect(open("https://a.example.com/x")).toBe("https://a.example.com/x");
    expect(open("https://b.example.com/y")).toBe("https://b.example.com/y");
  });

  test("nothing is listed that the text doesn't contain", () => {
    const messages = [
      "Read https://example.com/a), then [this](https://example.com/b?c[d]=e).",
      "https://a.example.com/x,https://b.example.com/y;example.org/z",
      "“https://example.com/guide”，example.com/other—and https://example.com/{id}|x",
      "https://archive.example.com/2020/https://example.com/page\u200b.",
    ];
    for (const message of messages) {
      const links = linksInText(message);
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        expect(message.includes(link) || message.includes(link.replace("https://", "")), link).toBe(true);
      }
    }
  });

  test("a very long message is searched quickly", () => {
    const started = performance.now();
    linksInText(`${"a.".repeat(200_000)} ${"https://example.com/).".repeat(10_000)} ${"-a".repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test.each([".", ")", "()", "!?"])("a link that ends in a very long run of %s is listed twice at most", (run) => {
    const started = performance.now();
    const links = linksInText(`https://example.com/guide${run.repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
    expect(links.length).toBeLessThanOrEqual(2);
  });
});
