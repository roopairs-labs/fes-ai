/* Limble's MCP endpoint, with two tools. It takes any keys: a stand-in doesn't
   see the headers of a request. */

type Message = { id?: number; method: string };

const RESULTS: Record<string, unknown> = {
  initialize: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "Limble", version: "1" },
  },
  "tools/list": {
    tools: [
      { name: "list_tasks", description: "List tasks", inputSchema: { type: "object" } },
      { name: "create_task", description: "Create a task", inputSchema: { type: "object" } },
    ],
  },
};

export async function answerLimble(request: Request): Promise<Response> {
  const { id, method }: Message = await request.json();
  if (id === undefined) return new Response(null, { status: 202 });
  return Response.json({ jsonrpc: "2.0", id, result: RESULTS[method] });
}
