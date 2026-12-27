import { describe, expect, test } from "bun:test";
import { PoliteHttp, type Transport } from "../src/core/http";
import { createConnectorClient } from "../src/search";
import { fixtureTransport, noSleep } from "./fixture-transport";

/* No answer is read past 4 MiB. The largest real one is Rational's list, 1.3 MB on 2026-12-27.
   Convex goes on downloading an answer until its request is aborted, so every request is. */

const MIB = 1024 * 1024;

/** An empty list and 16 MiB of spaces, with no length up front, and how much of it was read. */
function tooBig(status = 200) {
  const seen = { mib: 0 };
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode("[]")),
    pull(controller) {
      if (seen.mib >= 16) return controller.close();
      seen.mib += 0.25;
      controller.enqueue(new Uint8Array(MIB / 4).fill(0x20));
    },
  });
  return { response: new Response(body, { status }), seen };
}

/** A site that answers by path, and whether the request for a path was aborted. */
function site(answers: Record<string, () => Response>) {
  const signals = new Map<string, AbortSignal | null | undefined>();
  const transport: Transport = async (raw, init) => {
    const { pathname } = new URL(raw);
    signals.set(pathname, init.signal);
    return answers[pathname]?.() ?? new Response("", { status: 404 });
  };
  return {
    http: new PoliteHttp({ transport, sleep: noSleep }),
    aborted: (path: string) => signals.get(path)?.aborted,
  };
}

describe("an answer over the size limit", () => {
  test("is given up on as soon as it passes 4 MiB", async () => {
    const { response, seen } = tooBig();
    const { http, aborted } = site({ "/list": () => response });
    await expect(http.text("https://a.test/list")).rejects.toThrow("a.test returned data in an unexpected shape: more than 4 MiB");
    expect(aborted("/list")).toBe(true);
    expect(seen.mib).toBeLessThan(5);
  });

  test("one of exactly 4 MiB is read in full", async () => {
    const { http } = site({ "/list": () => new Response("é".repeat(2 * MIB)) });
    expect(await http.text("https://a.test/list")).toBe("é".repeat(2 * MIB));
  });

  test("a robots.txt that big keeps us off the site", async () => {
    const { http, aborted } = site({ "/robots.txt": () => tooBig().response, "/list": () => new Response("[]") });
    await expect(http.text("https://a.test/list")).rejects.toThrow("robots.txt disallows");
    expect(aborted("/robots.txt")).toBe(true);
  });

  test("a refusal's page is left where it is", async () => {
    const { response, seen } = tooBig(403);
    const { http, aborted } = site({ "/list": () => response });
    await expect(http.text("https://a.test/list")).rejects.toThrow("answered HTTP 403");
    expect(aborted("/list")).toBe(true);
    expect(seen.mib).toBeLessThan(1);
  });

  test("costs a search that source's companies and no others", async () => {
    const { transport } = fixtureTransport([
      (url) => (url.host === "www.truemfg.com" && url.pathname !== "/robots.txt" ? tooBig().response : null),
    ]);
    const { results, sources } = await createConnectorClient({ transport, sleep: noSleep }).search({ zip: "94122" });
    expect(sources.find(({ source }) => source === "true-mfg")?.status).toBe("error");
    expect(sources.filter(({ status }) => status === "error")).toHaveLength(1);
    expect(results.length).toBeGreaterThan(0);
  });
});
