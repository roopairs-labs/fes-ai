import { ConvexError, v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { searchableReply } from "./access";
import { takeSearches, TOO_MANY_SEARCHES } from "./quota";
import { STORES, type StoreSearchResult } from "./types";

/* A store search can wait on a card in the chat until the person presses
   Search (storeSearch.ts fromCard). `start` checks that the card is theirs
   and still waiting, marks it as running and takes the searches. `fill` saves
   what the stores answered on that same card, so a reload or another tab shows
   it too. If no store answered, the card waits again. */

const NOT_WAITING = "This search isn't waiting any more. Ask again in the chat.";
const RUNNING = "This search is already running. The products will show here.";

/** How long a press holds the card if its search is cut off. The stores get
 *  15 seconds (procurement/catalog.ts). */
const HOLD_MS = 20_000;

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
  ctx: MutationCtx,
  { messageId, userId, waitingFor }: { messageId: Id<"messages">; userId: string; waitingFor: string },
) {
  const found = await searchableReply(ctx, messageId, userId);
  const phases = found?.reply.phases ?? [];
  for (const [index, phase] of phases.entries()) {
    if (phase.kind !== "fes_products") continue;
    const saved = phase.fes as StoreSearchResult | undefined;
    if (saved?.output.status === "waiting" && saved.input.term === waitingFor) {
      const { status, notTyped, askedAt } = saved.output;
      const save = async (fes: StoreSearchResult) => {
        const next = [...phases];
        next[index] = { ...phase, fes };
        await ctx.db.patch(messageId, { phases: next, updatedAt: Date.now() });
      };
      return { saved, waiting: { status, notTyped }, askedAt, save };
    }
  }
  return null;
}

/** Returns when it was asked, which `fill` needs to name this press. */
export const start = internalMutation({
  args: card,
  returns: v.number(),
  handler: async (ctx, args) => {
    const found = await waitingCard(ctx, args);
    if (!found) throw new ConvexError(NOT_WAITING);
    const askedAt = Date.now();
    if (found.askedAt !== undefined && askedAt - found.askedAt < HOLD_MS) throw new ConvexError(RUNNING);
    if (!(await takeSearches(ctx, args.userId, STORES.length))) throw new ConvexError(TOO_MANY_SEARCHES);
    await found.save({ ...found.saved, output: { ...found.waiting, askedAt } });
    return askedAt;
  },
});

export const fill = internalMutation({
  args: { ...card, askedAt: v.number(), term: v.string(), stores: storeAnswers },
  returns: v.null(),
  handler: async (ctx, { askedAt, term, stores, ...args }) => {
    // The chat may have been locked, or the reply replaced, since `start`.
    const found = await waitingCard(ctx, args);
    if (!found || found.askedAt !== askedAt) throw new ConvexError(NOT_WAITING);
    const { saved, waiting, save } = found;
    if (stores.every(({ status }) => status === "failed")) await save({ ...saved, output: waiting });
    else {
      await save({
        tool: saved.tool,
        input: { ...saved.input, term },
        output: { status: "searched", stores, searchedAt: new Date().toISOString() },
      });
    }
    return null;
  },
});
