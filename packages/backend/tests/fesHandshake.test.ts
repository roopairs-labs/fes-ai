import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { createFesClient } from "../convex/fes/client";
import { createFesTools } from "../convex/fes/tools";

/* Every lookup in FES Directory opens with a handshake of two requests. A chat
   turn does it once, while the model is still writing the lookup, so the
   question itself doesn't wait for it. Against a real local HTTP server. */

type Method = "initialize" | "notifications/initialized" | "tools/call";
type Reply = (response: ServerResponse) => void;

const HANDSHAKE: Method[] = ["initialize", "notifications/initialized"];
const LOOKUP: Method = "tools/call";

const json =
  (body: unknown, headers: Record<string, string> = {}): Reply =>
  (response) =>
    response.writeHead(200, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const drop: Reply = (response) => response.socket?.destroy();
const ready = json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } });
const accepted: Reply = (response) => response.writeHead(202).end();
const answer = json({ jsonrpc: "2.0", id: 2, result: { structuredContent: { brands: [], hasMore: false } } });
const unknownCompany = json({
  jsonrpc: "2.0",
  id: 2,
  result: { isError: true, content: [{ type: "text", text: "NOT_FOUND: No published company has the slug." }] },
});

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

/** A directory that gives its nth request of a kind the nth reply; the last one repeats. */
async function directory({ initialize = [ready], call = [answer] }: { initialize?: Reply[]; call?: Reply[] } = {}) {
  const replies: Record<Method, Reply[]> = { initialize, "notifications/initialized": [accepted], "tools/call": call };
  const seen: Method[] = [];
  const sessions: (string | undefined)[] = [];
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { method } = JSON.parse(body) as { method: Method };
      seen.push(method);
      if (method === LOOKUP) sessions.push(request.headers["mcp-session-id"] as string | undefined);
      const nth = seen.filter((one) => one === method).length;
      replies[method][Math.min(nth, replies[method].length) - 1]!(response);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { seen, sessions, client: createFesClient({ url: `http://127.0.0.1:${port}/mcp/fes`, timeoutMs: 5_000 }) };
}

/** Waits until the directory has had this many requests, or fails. */
async function until(seen: Method[], count: number) {
  for (let i = 0; i < 200 && seen.length < count; i++) await Bun.sleep(10);
  expect(seen.length).toBe(count);
}

describe("a handshake made ahead of the lookup", () => {
  test("goes out when the model starts writing the lookup, and the lookup is one request", async () => {
    const { seen, client } = await directory();
    const { list_brands } = createFesTools({ client, onPhase: async () => {} });

    await list_brands.onInputStart?.({ toolCallId: "call-1", messages: [], context: undefined });
    await until(seen, 2);
    expect(seen).toEqual(HANDSHAKE);

    await list_brands.execute?.({}, { toolCallId: "call-1", messages: [], context: undefined });
    expect(seen).toEqual([...HANDSHAKE, LOOKUP]);
  });

  test("is not made twice by a lookup that arrives before it is done", async () => {
    let finish = () => {};
    const slow: Reply = (response) => void (finish = () => ready(response));
    const { seen, client } = await directory({ initialize: [slow] });

    client.prepare();
    await until(seen, 1);
    const lookups = [client.call("list_brands", { query: "Hobart" }), client.call("list_brands", { query: "Vulcan" })];
    finish();
    await Promise.all(lookups);
    expect(seen).toEqual([...HANDSHAKE, LOOKUP, LOOKUP]);
  });

  test("names the session the server gave it", async () => {
    const withSession = json({ jsonrpc: "2.0", id: 1, result: {} }, { "mcp-session-id": "s-1" });
    const { sessions, client } = await directory({ initialize: [withSession] });
    client.prepare();
    await client.call("list_brands", {});
    await client.call("list_brands", {});
    expect(sessions).toEqual(["s-1", "s-1"]);
  });

  test("doesn't fail the lookup when it fails", async () => {
    const { seen, client } = await directory({ initialize: [drop, ready] });
    client.prepare();
    await until(seen, 1);
    await expect(client.call("list_brands", {})).resolves.toMatchObject({ brands: [] });
    expect(seen).toEqual(["initialize", ...HANDSHAKE, LOOKUP]);
  });

  test("ends with the reply that asked for it", async () => {
    const { seen, client } = await directory({ initialize: [() => {}] });
    const stop = new AbortController();
    client.prepare(stop.signal);
    await until(seen, 1);
    stop.abort();
    await expect(client.call("list_brands", {}, stop.signal)).rejects.toThrow();
    expect(seen).toEqual(["initialize"]);
  });
});

test("the next lookup of a turn goes straight to its question", async () => {
  const { seen, client } = await directory();
  await client.call("list_brands", { query: "Hobart" });
  await client.call("list_brands", { query: "Vulcan" });
  expect(seen).toEqual([...HANDSHAKE, LOOKUP, LOOKUP]);
});

test("after a lookup that failed, the next one starts from the beginning", async () => {
  const { seen, client } = await directory({ call: [unknownCompany, answer] });
  await expect(client.call("get_company", { slug: "nobody" })).rejects.toMatchObject({ code: "not_found" });
  await client.call("list_brands", {});
  expect(seen).toEqual([...HANDSHAKE, LOOKUP, ...HANDSHAKE, LOOKUP]);
});
