import { ConvexError, v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { searchableReply } from "./access";
import { takeSearches, TOO_MANY_SEARCHES } from "./quota";
import { STORES, type StoreSearchResult } from "./types";

/* A store search can wait on a card in the chat until the person presses
   Search (storeSearch.ts fromCard). `start` checks that the card is theirs
   and still waiting, and takes the searches. `fill` saves what the stores
   answered on that same card, so a reload or another tab shows it too. */

const NOT_WAITING = "This search isn't waiting any more. Ask again in the chat.";

const card = {
  messageId: v.id("messages"),
  userId: v.string(),
  /** The words the card is waiting on, which tell it from others in the reply. */
  waitingFor: v.string(),
};

const store = v.union(v.literal("homedepot"), v.literal("lowes"), v.literal("amazon"));
const product = v.object({
  title: v.string(),
  url: v.string(),
  priceCents: v.union(v.number(), v.null()),
});
export const storeAnswers = v.array(
  v.union(
    v.object({ store, status: v.literal("ok"), products: v.array(product) }),
    v.object({ store, status: v.literal("failed") }),
  ),
);

async function waitingCard(
  ctx: QueryCtx,
  { messageId, userId, waitingFor }: { messageId: Id<"messages">; userId: string; waitingFor: string },
) {
  const found = await searchableReply(ctx, messageId, userId);
  const phases = found?.reply.phases ?? [];
  for (const [index, phase] of phases.entries()) {
    if (phase.kind !== "fes_products") continue;
    const saved = phase.fes as StoreSearchResult | undefined;
    if (saved?.output.status === "waiting" && saved.input.term === waitingFor) {
      return { phases, index, phase, saved };
    }
  }
  return null;
}

export const start = internalMutation({
  args: card,
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!(await waitingCard(ctx, args))) throw new ConvexError(NOT_WAITING);
    if (!(await takeSearches(ctx, args.userId, STORES.length))) throw new ConvexError(TOO_MANY_SEARCHES);
    return null;
  },
});

export const fill = internalMutation({
  args: { ...card, term: v.string(), stores: storeAnswers },
  returns: v.null(),
  handler: async (ctx, { term, stores, ...args }) => {
    // The chat may have been locked, or the reply replaced, since `start`.
    const waiting = await waitingCard(ctx, args);
    if (!waiting) throw new ConvexError(NOT_WAITING);
    const { index, phase, saved } = waiting;
    const result: StoreSearchResult = {
      tool: saved.tool,
      input: { ...saved.input, term },
      output: { status: "searched", stores, searchedAt: new Date().toISOString() },
    };
    const phases = [...waiting.phases];
    phases[index] = { ...phase, fes: result };
    await ctx.db.patch(args.messageId, { phases, updatedAt: Date.now() });
    return null;
  },
});
