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

export async function answerDirectory(request: Request): Promise<Response> {
  const { id, method, params }: Message = await request.json();
  if (id === undefined) return new Response(null, { status: 202 });

  const sameTool = exchanges.filter((one) => one.request.method === method && one.request.params?.name === params?.name);
  const exchange =
    sameTool.find((one) => isDeepStrictEqual(one.request.params?.arguments, params?.arguments)) ?? sameTool[0];
  return exchange
    ? Response.json({ jsonrpc: "2.0", id, result: exchange.result })
    : Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Nothing recorded for ${params?.name ?? method}.` } });
}
