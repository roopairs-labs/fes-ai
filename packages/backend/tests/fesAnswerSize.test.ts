import { expect, test } from "bun:test";

import { createFesClient, FesDirectoryError } from "../convex/fes/client";

/* FES Directory's answers are read up to 4 MiB, like a connected app's.
   Convex goes on downloading an answer until its request is aborted, so every request is. */

const MIB = 1024 * 1024;

/** A directory whose answer to a lookup is `mib` long, and how much of it was read. */
function directory(mib: number) {
  const seen = { lookups: 0, mib: 0, signals: new Set<AbortSignal | null | undefined>() };
  const answer = JSON.stringify({ jsonrpc: "2.0", id: 2, result: { structuredContent: { brands: [], hasMore: false } } });
  const fetchAnswer = async (_url: string | URL | Request, init?: RequestInit) => {
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    seen.signals.add(init?.signal);
    if (method !== "tools/call") return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    seen.lookups += 1;
    /* Spaces after the JSON, so an answer read to its end still parses. */
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(answer)),
      pull(controller) {
        if (seen.mib >= mib) return controller.close();
        seen.mib += 0.25;
        controller.enqueue(new Uint8Array(MIB / 4).fill(0x20));
      },
    });
    return new Response(body, { headers: { "content-type": "application/json" } });
  };
  return { seen, client: createFesClient({ url: "https://directory.test/mcp", fetch: fetchAnswer as typeof fetch }) };
}

test("a large answer is read", async () => {
  const { client } = directory(3);
  await expect(client.call("list_brands", {})).resolves.toMatchObject({ brands: [] });
});

test("one over 4 MiB is given up on and not asked for again", async () => {
  const { client, seen } = directory(16);
  const failure = await client.call("list_brands", {}).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(FesDirectoryError);
  expect(failure).toMatchObject({
    code: "bad_response",
    message: "FES Directory's answer was too long to read. Try again shortly.",
  });
  expect(seen.lookups).toBe(1);
  expect(seen.mib).toBeLessThan(5);
  expect([...seen.signals].map((signal) => signal?.aborted)).toEqual([true]);
});
