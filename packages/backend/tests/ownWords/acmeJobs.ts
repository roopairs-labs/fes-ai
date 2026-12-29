import { afterEach } from "bun:test";

import type { McpCallAuthorizer } from "../../convex/inference/mcp";
import { createMcpGatewayTools } from "../../convex/inference/mcp";
import { createTurnWords } from "../../convex/inference/ownWords/turn";

/* A made-up app, Acme Jobs, behind the chat's own gateway, and a reply that is
   read by the guard. Nothing touches the network. */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

export const APP = "Acme Jobs";
type Send = (id: number) => Response;
export const result = (value: unknown): Send => (id) => Response.json({ jsonrpc: "2.0", id, result: value });
export const text = (words: string): Send => result({ content: [{ type: "text", text: words }] });
export const refused = (words: string): Send => result({ isError: true, content: [{ type: "text", text: words }] });
export const rpcError = (code: number, message: string): Send => (id) =>
  Response.json({ jsonrpc: "2.0", id, error: { code, message } });
export const status = (code: number, body = ""): Send => () => new Response(body, { status: code });

const LISTED = result({ tools: [{ name: "update_job", inputSchema: { type: "object" } }] });

export function acmeJobs({ call = text("done"), list = LISTED, authorize }: { call?: Send; list?: Send; authorize?: McpCallAuthorizer } = {}) {
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body));
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "tools/list") return list(id);
    return method === "tools/call" ? call(id) : result({})(id);
  }) as typeof fetch;
  const words = createTurnWords();
  const { tools } = createMcpGatewayTools({
    resolveServers: async () => [{ id: "s1", revision: "r1", name: APP, url: "https://jobs.example.com/mcp", headers: [] }],
    onToolsListed: async () => {},
    onToolsListResult: async () => {},
    onToolResult: async () => {},
    onModelRead: words.hearCall,
    ...(authorize ? { authorize } : {}),
  });
  const run = async (tool: string, input: object = {}) =>
    String(await tools[tool]!.execute!({ integration: APP, tool: "update_job", ...input }, { toolCallId: "call", messages: [], context: undefined }));
  return {
    words,
    /** Each returns what the model reads. */
    call: (input?: object) => run("mcp_call_tool", input),
    list: () => run("mcp_list_tools"),
    read: (input: object) => run("read_app_answer", input),
  };
}

type Words = ReturnType<typeof createTurnWords>;

/** What a person reads of `reply` when it is written `size` letters at a time. */
export function shown(words: Words, reply: string, size = 1): string {
  let read = "";
  for (let at = 0; at < reply.length; at += size) read += words.reply.push(reply.slice(at, at + size));
  return read + words.reply.end();
}
