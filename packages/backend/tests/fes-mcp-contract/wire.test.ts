import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { createFesClient, FesDirectoryError } from "../../convex/fes/client";
import type { FesToolName } from "../../convex/fes/schemas";
import { recorded, recordedCalls, type RecordedCall } from "./contract";

/* The real client against a server that answers with the recorded exchanges,
   in both body formats the MCP Streamable HTTP transport allows. */

const ENDPOINT = "https://fes.test/mcp/fes";
const FORMATS = ["application/json", "text/event-stream"] as const;

type Format = (typeof FORMATS)[number];
type Sent = { headers: Headers; body: { id?: number; method: string; params?: unknown } };

/** A stream may carry keepalives and notifications ahead of the answer. */
function reply(format: Format, message: object): Response {
  const headers = { "content-type": format };
  if (format === "application/json") return new Response(JSON.stringify(message), { headers });
  const notice = { jsonrpc: "2.0", method: "notifications/message", params: { level: "info" } };
  const events = [notice, message].map((data) => `event: message\ndata: ${JSON.stringify(data)}\n\n`);
  return new Response(`: keepalive\n\n${events.join("")}`, { headers });
}

function recordedServer(call: RecordedCall, format: Format) {
  const sent: Sent[] = [];
  const server = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Sent["body"];
    sent.push({ headers: new Headers(init.headers), body });
    if (body.id === undefined) return new Response(null, { status: 202 });
    const { response } = body.method === "initialize" ? recorded("initialize") : call;
    return reply(format, { ...response, id: body.id });
  }) as unknown as typeof fetch;
  return { sent, client: createFesClient({ url: ENDPOINT, fetch: server }) };
}

const cases = recordedCalls.flatMap((call) =>
  FORMATS.map((format) => [call.file, format, call] as const),
);

describe("the directory client on the wire", () => {
  beforeEach(() => {
    spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    mock.restore();
  });

  test.each(cases)("%s as %s", async (_file, format, call) => {
    const { sent, client } = recordedServer(call, format);
    const answer = client.call(call.tool as FesToolName, call.args);

    if (call.result.isError) await expect(answer).rejects.toBeInstanceOf(FesDirectoryError);
    else expect(await answer).toMatchObject(call.result.structuredContent as never);

    expect(sent.at(-1)?.body).toMatchObject({
      method: "tools/call",
      params: { name: call.tool, arguments: call.args },
    });
  });

  test("agrees on the recorded protocol version and names it on every later request", async () => {
    const [call] = recordedCalls;
    const { request, response } = recorded("initialize");
    const { sent, client } = recordedServer(call, "application/json");
    await client.call(call.tool as FesToolName, call.args);

    const [opening, ...later] = sent;
    expect(opening.body).toMatchObject({
      method: "initialize",
      params: { protocolVersion: request.params.protocolVersion },
    });
    expect(later.length).toBeGreaterThan(0);
    for (const { headers } of later) {
      expect(headers.get("mcp-protocol-version")).toBe(response.result.protocolVersion as string);
    }
  });

  test("offers both body formats on every request", async () => {
    const [call] = recordedCalls;
    const { sent, client } = recordedServer(call, "application/json");
    await client.call(call.tool as FesToolName, call.args);
    for (const { headers } of sent) {
      for (const format of FORMATS) expect(headers.get("accept")).toContain(format);
    }
  });
});
