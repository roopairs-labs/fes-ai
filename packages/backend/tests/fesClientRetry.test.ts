import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { createFesClient, type FesErrorCode } from "../convex/fes/client";

/* The FES Directory client against a real local HTTP server, so a dropped
   connection, a gateway error and a silent server are the real thing. */

type Method = "initialize" | "notifications/initialized" | "tools/call";
type Reply = (response: ServerResponse) => void;

const BRANDS = { brands: [], hasMore: false };

const drop: Reply = (response) => response.socket?.destroy();
const silent: Reply = () => {};
const status =
  (code: number): Reply =>
  (response) =>
    response.writeHead(code).end("upstream detail nobody should see");
const json =
  (body: unknown): Reply =>
  (response) =>
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
const cutOff: Reply = (response) => {
  response.writeHead(200, { "content-type": "application/json", "content-length": "5000" });
  response.write('{"jsonrpc":');
  setTimeout(() => response.socket?.destroy(), 10);
};
const ready = json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } });
const accepted: Reply = (response) => response.writeHead(202).end();
const answer = json({ jsonrpc: "2.0", id: 2, result: { structuredContent: BRANDS } });

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

/** A directory that gives its nth request of each kind the nth reply; the last one repeats. */
async function directory(faults: { initialize?: Reply[]; ack?: Reply[]; call?: Reply[] }) {
  const replies: Record<Method, Reply[]> = {
    initialize: faults.initialize ?? [ready],
    "notifications/initialized": faults.ack ?? [accepted],
    "tools/call": faults.call ?? [answer],
  };
  const seen: Method[] = [];
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const { method } = JSON.parse(body) as { method: Method };
      seen.push(method);
      const nth = seen.filter((m) => m === method).length;
      replies[method][Math.min(nth, replies[method].length) - 1]!(response);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    calls: () => seen.filter((m) => m === "tools/call").length,
    client: (timeoutMs = 5_000) => createFesClient({ url: `http://127.0.0.1:${port}/mcp/fes`, timeoutMs }),
  };
}

describe("a lookup that hits a passing fault is tried once more", () => {
  test.each<[string, Reply]>([
    ["the connection drops", drop],
    ["the answer is cut off halfway", cutOff],
    ["a gateway answers 502", status(502)],
    ["the server answers 503", status(503)],
  ])("%s, then the answer arrives", async (_name, fault) => {
    const fes = await directory({ call: [fault, answer] });
    await expect(fes.client().call("list_brands", {})).resolves.toMatchObject({ brands: [] });
    expect(fes.calls()).toBe(2);
  });

  test("a fault on the handshake counts too, and the whole exchange starts over", async () => {
    const fes = await directory({ initialize: [drop, ready] });
    await expect(fes.client().call("list_brands", {})).resolves.toMatchObject({ brands: [] });
    expect(fes.seen).toEqual(["initialize", "initialize", "notifications/initialized", "tools/call"]);
  });

  test("a fault that stays gets two tries, then the usual plain message", async () => {
    const fes = await directory({ call: [status(502)] });
    const failure = await fes.client().call("list_brands", {}).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "FesDirectoryError", code: "server" });
    expect(String(failure)).toContain("FES Directory had a problem (HTTP 502). Try again shortly.");
    expect(String(failure)).not.toContain("upstream detail");
    expect(fes.calls()).toBe(2);
  });
});

describe("a lookup the directory answered is not repeated", () => {
  test.each<[string, Reply, FesErrorCode]>([
    ["429, it asked us to slow down", status(429), "rate_limited"],
    ["401, the key was refused", status(401), "unauthorized"],
    ["404, the endpoint is wrong", status(404), "unreachable"],
    ["search details it rejects", json({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "bad" } }), "tool"],
    ["a tool error", json({ jsonrpc: "2.0", id: 2, result: { isError: true, content: [] } }), "tool"],
    ["an answer off contract", json({ jsonrpc: "2.0", id: 2, result: { structuredContent: { brands: "x" } } }), "bad_response"],
  ])("%s", async (_name, reply, code) => {
    const fes = await directory({ call: [reply] });
    await expect(fes.client().call("list_brands", {})).rejects.toMatchObject({ code });
    expect(fes.calls()).toBe(1);
  });
});

describe("the time limit covers every try together", () => {
  test("a silent server is asked once and fails at the limit", async () => {
    const fes = await directory({ call: [silent] });
    const started = Date.now();
    await expect(fes.client(300).call("list_brands", {})).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(fes.calls()).toBe(1);
  });

  test("a server that goes silent during the handshake fails at the limit too", async () => {
    const fes = await directory({ ack: [silent] });
    const started = Date.now();
    await expect(fes.client(300).call("list_brands", {})).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a second try only gets the time that is left", async () => {
    const fes = await directory({ call: [drop, silent] });
    const started = Date.now();
    await expect(fes.client(1_200).call("list_brands", {})).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(fes.calls()).toBe(2);
  });
});
