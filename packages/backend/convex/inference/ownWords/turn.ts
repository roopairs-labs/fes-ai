import type { ModelMessage, Tool } from "ai";

import { createOwnWordsGuard } from "./guard";
import { type Outcome, ownTexts } from "./heard";
import { createOwnWords } from "./match";
import { createWrittenWords, withoutOurWords, WRITE_IT_AGAIN } from "./written";

/** What a person reads when all a model wrote was ours. */
export const NOTHING_OF_ITS_OWN =
  "I got an answer but couldn't put it into words. Send the message again and I'll try once more.";

/** Our own words in one turn: hears everything the model is given, and keeps it
 *  out of the reply, the thoughts and whatever the model makes. */
export function createTurnWords() {
  const words = createOwnWords();
  const written = createWrittenWords(words);
  /** The documents that are files, by id. */
  const files = new Set<unknown>();
  let last: { app: string; outcome: Outcome } | undefined;

  const hear = (told: string, outcome: Outcome = "worked", app = "") => {
    const { texts, tags } = ownTexts(told, outcome, app);
    words.add(texts, tags);
  };

  return {
    reply: createOwnWordsGuard(words),
    thought: createOwnWordsGuard(words, { silent: true }),
    written,
    hear,
    /** What the gateway to connected apps gave the model. */
    hearCall(told: string, about: { app: string; outcome: Outcome }) {
      last = about;
      hear(told, about.outcome, about.app);
    },
    /** What already stands in the chat's documents and pages stays in them. */
    leaveMade(made: readonly { id: string; title: string; content: string; format?: string }[]) {
      for (const { id, title, content, format } of made) {
        written.leave([title, content]);
        if (format === "code") files.add(id);
      }
    },
    /** The messages of this turn: the record of earlier replies, and what came of
     *  a call that was approved. The rest is what the person wrote. */
    hearMessages(messages: readonly ModelMessage[], approvedApp?: string) {
      for (const { role, content } of messages) {
        if (role !== "user") continue;
        for (const part of typeof content === "string" ? [{ type: "text" as const, text: content }] : content) {
          if (part.type !== "text") continue;
          if (part.text.startsWith("<whirl_system_log>\n")) hear(part.text);
          else if (!part.text.startsWith("<approved_action>\n")) written.leave([part.text]);
          else if (approvedApp !== undefined) hear(part.text, last?.outcome ?? "held back", last?.app ?? approvedApp);
        }
      }
    },
    /** The same tools. Results with a block of ours in them are heard, such as a
     *  web page or a directory lookup. The gateway reports its own. What the model
     *  makes with one is made without our words. */
    listenTo<T extends Record<string, Tool>>(tools: T): T {
      const heard = Object.entries(tools).map(([name, tool]) => {
        const { execute } = tool;
        if (!execute || name.startsWith("mcp_")) return [name, tool];
        const listening: Tool["execute"] = async (input, options) => {
          const kept = withoutOurWords(written, name, input, (id) => files.has(id));
          if (!kept) {
            hear(WRITE_IT_AGAIN);
            throw new Error(WRITE_IT_AGAIN);
          }
          const result: unknown = await execute(kept.input, options);
          if (name === "createCodeDocument") files.add((result as { documentId?: string }).documentId);
          if (typeof result === "string" && /^<\w+_(?:data|notice)\b/m.test(result)) hear(result);
          return result;
        };
        return [name, { ...tool, execute: listening }];
      });
      return Object.fromEntries(heard) as T;
    },
  };
}
