import { jsonSchema, tool, type Tool } from "ai";

import { CONTRACT, definition } from "./check";
import type { FesDataClient } from "./client";
import { FesDataError, UNAVAILABLE_MESSAGE } from "./errors";
import { issuesForModel, sheetForModel } from "./forModel";
import { FES_DATA_TOOL_NAMES, type FesDataToolName } from "./names";
import type { FesDataInput } from "./request";
import { buildSheet } from "./sheet";
import type { FesDataSheet } from "./sheet/types";

/* The FES Data tools a chat gets. Each call saves a card onto the reply and
   gives the model the same facts, without any price or stock figure. */

export type FesDataPhaseWrite = { toolCallId: string } & (
  | { sheet: FesDataSheet }
  | { error: string }
  /** Nothing to show: drop this call's pending card. */
  | { skipped: true }
);

/** Appended to descriptions that would otherwise promise the model a figure. */
const FIGURES_ON_CARD = " You don't get the prices or stock levels: the user reads them on the card.";

type Field = { type?: unknown };

/** Models send "" or null for what they leave out, and numbers as text. */
function cleanInput(name: FesDataToolName, raw: unknown): FesDataInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const fields = (definition(`${name}_input`).properties ?? {}) as Record<string, Field>;
  return Object.fromEntries(
    Object.entries(raw)
      .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value] as const)
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .map(([key, value]) => {
        const isNumberAsText = fields[key]?.type === "integer" && typeof value === "string" && /^\d+$/.test(value);
        return [key, isNumberAsText ? Number(value) : value];
      }),
  );
}

/** Every string on a card, for checks on what may be shown. */
export function sheetWords(sheet: FesDataSheet): string {
  const words: string[] = [];
  JSON.stringify(sheet, (_key, value) => {
    if (typeof value === "string") words.push(value);
    return value;
  });
  return words.join("\n");
}

export function createFesDataTools({
  client,
  onPhase,
  mayShow,
}: {
  client: FesDataClient;
  onPhase: (write: FesDataPhaseWrite) => Promise<void>;
  mayShow: (words: string) => boolean;
}): Record<FesDataToolName, Tool> {
  async function look(name: FesDataToolName, raw: unknown, toolCallId: string, stop?: AbortSignal) {
    try {
      const reply = await client.call(name, cleanInput(name, raw), stop);
      if (reply.kind === "invalid") {
        await onPhase({ toolCallId, skipped: true });
        return `Nothing was looked up. Fix the call, or ask the user if only they can say.\n${issuesForModel(reply.issues)}`;
      }
      const sheet = buildSheet(name, reply);
      if (!mayShow(sheetWords(sheet))) {
        await onPhase({ toolCallId, skipped: true });
        return "This lookup can't be shown in this chat. Don't answer it from memory.";
      }
      await onPhase({ toolCallId, sheet });
      return sheetForModel(sheet);
    } catch (error) {
      if (stop?.aborted) throw error;
      if (!(error instanceof FesDataError)) {
        console.error(`[fes-data] ${name} failed: ${error instanceof Error ? error.name : "unknown error"}`);
      }
      const message = error instanceof FesDataError ? error.message : UNAVAILABLE_MESSAGE;
      await onPhase({ toolCallId, error: message });
      return `${message} Tell the user that, and don't state anything about it from memory.`;
    }
  }

  const entries = FES_DATA_TOOL_NAMES.map((name) => {
    const { description } = CONTRACT.tools[name];
    const fesDataTool = tool({
      description: name === "get_offers" ? `${description}${FIGURES_ON_CARD}` : description,
      inputSchema: jsonSchema<unknown>(definition(`${name}_input`) as Parameters<typeof jsonSchema>[0]),
      execute: (raw, { toolCallId, abortSignal }) => look(name, raw, toolCallId, abortSignal),
    });
    return [name, fesDataTool] as const;
  });
  return Object.fromEntries(entries) as Record<FesDataToolName, Tool>;
}
