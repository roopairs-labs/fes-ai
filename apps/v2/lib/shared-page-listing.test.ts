// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, mock, test } from "bun:test";
import type { Metadata } from "next";

/* Pages people open by a link they were given ask search engines to leave
   them out. */

const UNLISTED = { index: false, follow: false };

mock.module("convex/browser", () => ({
  ConvexHttpClient: class {
    query = async () => ({ title: "Walk-in cooler", messages: [], documents: {}, visualizations: {} });
  },
}));
process.env.NEXT_PUBLIC_CONVEX_URL = "https://example.convex.cloud";

describe("search engines leave out", () => {
  const shared = { params: Promise.resolve({ shareId: "abc" }) };
  const made = { params: Promise.resolve({ shortId: "abc" }) };
  const pages: [string, () => Promise<Metadata>][] = [
    ["a shared chat", async () => (await import("../app/share/[shareId]/page")).generateMetadata(shared)],
    ["its transcript", async () => (await import("../app/share/[shareId]/raw/page")).generateMetadata(shared)],
    ["a shared document", async () => (await import("../app/doc/[shortId]/page")).generateMetadata(made)],
    ["a shared visual", async () => (await import("../app/visual/[shortId]/page")).generateMetadata(made)],
  ];
  test.each(pages)("%s", async (_what: string, head: () => Promise<Metadata>) => {
    expect((await head()).robots).toEqual(UNLISTED);
  });

  test("the transcript as plain text", async () => {
    const { GET } = await import("../app/share/[shareId]/raw.md/route");
    const answer = await GET(new Request("https://fes.ai/share/abc/raw.md"), shared);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });
});

test("public pages stay listed", async () => {
  const { publicPageMetadata } = await import("./seo");
  expect(publicPageMetadata({ title: "Pricing", path: "/pricing" }).robots).toBeUndefined();
});
