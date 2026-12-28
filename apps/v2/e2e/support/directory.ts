import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

/* fes.directory's MCP endpoint, answering from the exchanges recorded in
   docs/fes/mcp-transcripts. A question nobody recorded gets the recorded
   answer of the same tool. */

type Message = { id?: number; method: string; params?: { name?: string; arguments?: unknown } };

const RECORDINGS = resolve("../../docs/fes/mcp-transcripts");

const exchanges = readdirSync(RECORDINGS)
  .filter((name) => /^\d/.test(name))
  .sort()
  .map((name) => {
    const [request, response] = readFileSync(join(RECORDINGS, name), "utf8")
      .matchAll(/```json\n([\s\S]*?)\n```/g)
      .map(([, json]) => JSON.parse(json));
    return { request: request as Message, result: response.result as unknown };
  });

const PARTS_HANDOFF_COMPANY = {
  slug: "fixture-fremont-refrigeration",
  name: "Fixture Fremont Refrigeration",
  types: ["service-companies"],
  place: "Fremont, CA",
  miles: 4,
  lat: 37.52,
  lng: -121.97,
  phone: "510-555-0101",
  coverage: { state: "covered", reason: "Fixture ZIP coverage", via: "zip" },
};

function partsHandoff(name?: string, args?: unknown) {
  const input = args as { near?: { zip?: string }; brand?: string; relation?: string; type?: string; query?: string } | undefined;
  if (input?.near?.zip !== "94538") return undefined;
  if (name === "find_by_brand" && input.brand?.toLowerCase() === "true") {
    const results = input.relation === "parts"
      ? [{ slug: "fixture-parts-counter", name: "Fixture Parts Counter", types: ["parts-suppliers"] }]
      : [];
    return { brand: { slug: "true", name: "True" }, results };
  }
  if (name === "search_companies" && input.type === "service-companies" && !input.brand && input.query === "refrigeration") {
    return { results: [PARTS_HANDOFF_COMPANY] };
  }
  return undefined;
}

export async function answerDirectory(request: Request): Promise<Response> {
  const { id, method, params }: Message = await request.json();
  if (id === undefined) return new Response(null, { status: 202 });

  const fixture = method === "tools/call" && partsHandoff(params?.name, params?.arguments);
  if (fixture) return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: fixture, content: [] } });

  const sameTool = exchanges.filter((one) => one.request.method === method && one.request.params?.name === params?.name);
  const exchange =
    sameTool.find((one) => isDeepStrictEqual(one.request.params?.arguments, params?.arguments)) ?? sameTool[0];
  return exchange
    ? Response.json({ jsonrpc: "2.0", id, result: exchange.result })
    : Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Nothing recorded for ${params?.name ?? method}.` } });
}
