import { describe, expect, test } from "bun:test";
import { PoliteHttp, type Transport } from "../src/core/http";
import { createConnectorClient } from "../src/search";
import { fixtureTransport, noSleep } from "./fixture-transport";

/* No answer is read past 4 MiB. The largest real one is Rational's list, 1.3 MB on 2026-12-27. */

const MIB = 1024 * 1024;

/** An empty list and 16 MiB of spaces, with no length up front, and how much of it was read. */
function tooBig() {
  const seen = { mib: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new TextEncoder().encode("[]")),
    pull(controller) {
      if (seen.mib >= 16) return controller.close();
      seen.mib += 0.25;
      controller.enqueue(new Uint8Array(MIB / 4).fill(0x20));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { response: new Response(body), seen };
}

function site(answers: Record<string, () => Response>) {
  const transport: Transport = async (raw) =>
    answers[new URL(raw).pathname]?.() ?? new Response("", { status: 404 });
  return new PoliteHttp({ transport, sleep: noSleep });
}

describe("an answer over the size limit", () => {
  test("is given up on as soon as it passes 4 MiB", async () => {
    const { response, seen } = tooBig();
    const http = site({ "/list": () => response });
    await expect(http.text("https://a.test/list")).rejects.toThrow("a.test returned data in an unexpected shape: more than 4 MiB");
    expect(seen.cancelled).toBe(true);
    expect(seen.mib).toBeLessThan(5);
  });

  test("one of exactly 4 MiB is read in full", async () => {
    const http = site({ "/list": () => new Response("é".repeat(2 * MIB)) });
    expect(await http.text("https://a.test/list")).toBe("é".repeat(2 * MIB));
  });

  test("a robots.txt that big keeps us off the site", async () => {
    const { response, seen } = tooBig();
    const http = site({ "/robots.txt": () => response, "/list": () => new Response("[]") });
    await expect(http.text("https://a.test/list")).rejects.toThrow("robots.txt disallows");
    expect(seen.cancelled).toBe(true);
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
