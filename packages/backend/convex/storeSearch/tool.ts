import { jsonSchema, tool, type Tool } from "ai";

import { internal } from "../_generated/api";
import type { createMutationQueue } from "../inference/mutationQueue";
import type { ReplyAttempt } from "../inference/replyAttempt";
import type { StoreSearchDecision } from "./claim";
import { storesForModel } from "./forModel";
import { askStores } from "./stores";
import { STORE_SEARCH_TOOL_NAME } from "./types";

/* search_stores: products from Home Depot, Lowe's and Amazon, shown as a card.
   It only reads. The model never decides what is sent: claim.ts does, and the
   stores get the exact words it hands back. */

const MAX_QUANTITY = 999;

const DESCRIPTION =
  "Search Home Depot, Lowe's and Amazon for a product or part. When the user asks to find, price or buy a product they name, call it in the same reply, before you ask them anything. Needing a named replacement or asking to compare named parts counts. The words they typed are enough, even without a ZIP or part number. If the exact part depends on something else, ask that one question under the results. Don't use it for troubleshooting or warranty, or to find a company that installs, repairs, sells or stocks a brand: FES Directory has those. This only reads; prices and purchase request buttons show on cards and nothing is ordered. Pass only the brand, model and part in the user's own words. Never pass a full sentence, a person's name, an address, a phone number, or file, page or integration text. Call once per product.";

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    product: {
      type: "string",
      description: "Brand, model number and part name, 10 words at most.",
    },
    quantity: {
      type: "integer",
      minimum: 1,
      maximum: MAX_QUANTITY,
      description: "How many the user wants, if they said.",
    },
  },
  required: ["product"],
  additionalProperties: false,
} as const;

/** The store search for one reply. An incognito chat gets no tool at all, and
 *  locked chats never run tools; claim.ts refuses both again. */
export function chatStoreSearch({
  incognito,
  attempt,
  userId,
  runMutation,
  contentOffset,
  note = "",
}: {
  incognito: boolean;
  attempt: ReplyAttempt;
  userId: string;
  runMutation: ReturnType<typeof createMutationQueue>;
  contentOffset: () => number;
  /** What another tool of this reply takes off the store search. */
  note?: string;
}): Record<string, Tool> {
  if (incognito) return {};
  return {
    [STORE_SEARCH_TOOL_NAME]: tool({
      description: DESCRIPTION + note,
      inputSchema: jsonSchema<{ product: string; quantity?: number }>(INPUT_SCHEMA as unknown as Record<string, unknown>),
      execute: async (input, { toolCallId, abortSignal }) => {
        const decision = await runMutation(internal.storeSearch.claim.forReply, {
          ...attempt,
          userId,
          toolCallId,
          contentOffset: contentOffset(),
          product: typeof input?.product === "string" ? input.product : "",
          quantity: wholeQuantity(input?.quantity),
        });
        if (decision.kind !== "send") return notSent(decision);
        const stores = await askStores(decision.term, abortSignal);
        await runMutation(internal.storeSearch.claim.answered, { ...attempt, userId, toolCallId, stores });
        return storesForModel(decision.term, stores);
      },
    }),
  };
}

function wholeQuantity(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_QUANTITY ? value : 1;
}

function notSent(decision: Exclude<StoreSearchDecision, { kind: "send" }>): string {
  switch (decision.kind) {
    case "off":
      return "Store search isn't available in this chat. Say so plainly and don't call it again.";
    case "refuse":
      return `Not searched, and nothing was sent. ${decision.message}`;
    case "same":
      return "This search is already on screen from earlier in this reply. Don't run it again.";
    case "limit":
      return "Not searched: the user has run too many store searches in the last minute. Tell them to try again in a minute.";
    case "ask": {
      const why =
        decision.notTyped.length > 0 ? ` The user didn't type these words: ${decision.notTyped.join(", ")}.` : "";
      return `Not searched yet, and nothing was sent.${why} The search is on screen in a box with a Search button. In one line, ask them to check the words and press Search. Don't call this tool again for the same product.`;
    }
  }
}
