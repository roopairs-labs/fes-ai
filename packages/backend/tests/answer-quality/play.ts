import { asSchema, type JSONSchema7 } from "ai";

import { assistantHistoryEvents } from "../../convex/inference/attachments";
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
  /** What the app sent the directory for this call. */
  requests: DirectoryRequest[];
};

export async function playCalls(calls: ExpectedCall[]): Promise<PlayedCall[]> {
  const { client, requests } = recordedDirectory();
  const { tools, saved } = createToolbox(client);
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
  const played = await Promise.all(before.map(({ calls }) => playCalls(calls)));
  const saved = played.map((calls) => calls.flatMap((call) => (call.saved ? [call.saved] : [])));
  const text = before.flatMap(({ ask, reply }, i) => {
    const phases = saved[i]!.map((fes) => ({ kind: "fes_listings", fes }));
    return [ask, reply, ...assistantHistoryEvents({ content: reply, phases: phases as never })];
  });
  return { text: text.join("\n"), results: JSON.stringify(saved) };
}
