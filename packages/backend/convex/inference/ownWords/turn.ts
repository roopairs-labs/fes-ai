import type { ModelMessage, Tool } from "ai";

import { createOwnWordsGuard } from "./guard";
import { type Outcome, ownTexts } from "./heard";
import { createOwnWords } from "./match";

/** What a person reads when all a model wrote was ours. */
export const NOTHING_OF_ITS_OWN =
  "I got an answer but couldn't put it into words. Send the message again and I'll try once more.";

/** Our own words in one turn: hears everything the model is given, and keeps it
 *  out of the reply and the thoughts. */
export function createTurnWords() {
  const words = createOwnWords();
  let last: { app: string; outcome: Outcome } | undefined;

  const hear = (told: string, outcome: Outcome = "worked", app = "") => {
    const { texts, tags } = ownTexts(told, outcome, app);
    words.add(texts, tags);
  };

  return {
    reply: createOwnWordsGuard(words),
    thought: createOwnWordsGuard(words, { silent: true }),
    hear,
    /** What the gateway to connected apps gave the model. */
    hearCall(told: string, about: { app: string; outcome: Outcome }) {
      last = about;
      hear(told, about.outcome, about.app);
    },
    /** The messages of this turn: the record of earlier replies, and what came of
     *  a call that was approved. */
    hearMessages(messages: readonly ModelMessage[], approvedApp?: string) {
      for (const { role, content } of messages) {
        if (role !== "user" || typeof content === "string") continue;
        for (const part of content) {
          if (part.type !== "text") continue;
          if (part.text.startsWith("<whirl_system_log>\n")) hear(part.text);
          if (approvedApp !== undefined && part.text.startsWith("<approved_action>\n")) {
            hear(part.text, last?.outcome ?? "held back", last?.app ?? approvedApp);
          }
        }
      }
    },
    /** The same tools. Results with a block of ours in them are heard, such as a
     *  web page or a directory lookup. The gateway reports its own. */
    listenTo<T extends Record<string, Tool>>(tools: T): T {
      const heard = Object.entries(tools).map(([name, tool]) => {
        const { execute } = tool;
        if (!execute || name.startsWith("mcp_")) return [name, tool];
        const listening: Tool["execute"] = async (input, options) => {
          const result: unknown = await execute(input, options);
          if (typeof result === "string" && /^<\w+_(?:data|notice)\b/m.test(result)) hear(result);
          return result;
        };
        return [name, { ...tool, execute: listening }];
      });
      return Object.fromEntries(heard) as T;
    },
  };
}
