import { asSchema, type JSONSchema7 } from "ai";

import { assistantHistoryEvents } from "../../convex/inference/attachments";
import { STORE_SEARCH_TOOL_NAME } from "../../convex/storeSearch/types";
import type { ExpectedCall, Turn } from "./questions";
import { recordedDirectory, type DirectoryRequest } from "./recordings";
import { createToolbox, type SavedResult } from "./toolbox";

/** One lookup, run through the app's own tools the way a turn runs it. */
export type PlayedCall = {
  tool: string;
  input: Record<string, unknown>;
  /** What the app saved for the cards, or null when nothing came back. */
  saved: SavedResult | null;
  /** What the model read. */
  text: string;
  /** The arguments the model is told it can pass. */
  schema: JSONSchema7;
  /** What the app sent the directory or the stores for this call. */
  requests: DirectoryRequest[];
};

/** `said` is what the person wrote. Only a store search needs it. */
export async function playCalls(calls: ExpectedCall[], said: readonly string[] = []): Promise<PlayedCall[]> {
  const { client, requests } = recordedDirectory();
  const { tools, saved } = createToolbox(client, { said, requests });
  const played: PlayedCall[] = [];
  for (const [i, { tool: name, args }] of calls.entries()) {
    const tool = tools[name]!;
    const toolCallId = `call-${i}`;
    const sentBefore = requests.length;
    const text = String(await tool.execute!(args, { toolCallId, messages: [], context: {} }));
    played.push({
      tool: name,
      input: args,
      saved: saved.get(toolCallId) ?? null,
      text,
      schema: await asSchema(tool.inputSchema).jsonSchema,
      requests: requests.slice(sentBefore),
    });
  }
  return played;
}

/** What the next turn is told about earlier ones: the words, plus the record
 *  of what the tools did (assistantHistoryEvents). */
export async function historyText(before: Turn[]): Promise<{ text: string; results: string }> {
  const said = before.map(({ ask }) => ask);
  const played = await Promise.all(before.map(({ calls }, i) => playCalls(calls, said.slice(0, i + 1))));
  const saved = played.map((calls) => calls.flatMap((call) => (call.saved ? [call.saved] : [])));
  const text = before.flatMap(({ ask, reply }, i) => {
    const phases = saved[i]!.map((fes) => ({ kind: fes.tool === STORE_SEARCH_TOOL_NAME ? "fes_products" : "fes_listings", fes }));
    return [ask, reply, ...assistantHistoryEvents({ content: reply, phases: phases as never })];
  });
  return { text: text.join("\n"), results: JSON.stringify(saved) };
}
