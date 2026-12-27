import { v, type Infer } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { attemptStreamId, isOpenAttempt } from "../inference/replyAttempt";
import { searchableReply } from "./access";
import { storeAnswers } from "./card";
import { chatTerm } from "./chatTerm";
import { takeSearches, TOO_MANY_SEARCHES } from "./quota";
import { typedInChat } from "./typed";
import { STORE_SEARCH_TOOL_NAME, STORES, type StoreSearchOutput, type StoreSearchResult } from "./types";

/* The one way a chat gets words it may send to the stores. `forReply` decides
   in a single transaction, from saved rows: whose chat it is, their seat, that
   it is neither locked nor incognito, that the reply is still running, the
   words the person typed, and their searches left this minute. It puts the
   words on the reply's card before anything is sent, so a reply that ends
   early still shows them. `answered` then adds what the stores said. `offer`
   is for a reply that ends without a search somebody asked for. */

const decision = v.union(
  v.object({ kind: v.literal("send"), term: v.string() }),
  v.object({ kind: v.literal("ask"), term: v.string(), notTyped: v.array(v.string()) }),
  v.object({ kind: v.literal("refuse"), message: v.string() }),
  /** These words already have a card in this reply. */
  v.object({ kind: v.literal("same") }),
  /** No searches left this minute. */
  v.object({ kind: v.literal("limit") }),
  /** This person may not search from this chat, or the reply has ended. */
  v.object({ kind: v.literal("off") }),
);
export type StoreSearchDecision = Infer<typeof decision>;

const attempt = {
  assistantId: v.id("messages"),
  streamId: attemptStreamId,
  userId: v.string(),
  toolCallId: v.string(),
};

/** Puts a call's card where its pending one is, or takes that one away. When
 *  the whole call arrives at once the pending one can still be on its way, so
 *  its key is kept: addAssistantPhase skips a key it has seen. */
async function settle(
  ctx: MutationCtx,
  reply: Doc<"messages">,
  { toolCallId, contentOffset }: { toolCallId: string; contentOffset: number },
  card: { fes: StoreSearchResult; toolCallId: string } | { fes: StoreSearchResult } | { error: string } | null,
) {
  const phases = [...(reply.phases ?? [])];
  const opened = phases.findIndex(
    (phase) => phase.kind === "fes_products" && phase.pending && phase.toolCallId === toolCallId,
  );
  const settled = card
    ? [{ kind: "fes_products" as const, contentOffset: phases[opened]?.contentOffset ?? contentOffset, ...card }]
    : [];
  if (opened < 0) phases.push(...settled);
  else phases.splice(opened, 1, ...settled);
  const key = `tool:${toolCallId}`;
  const keys = reply.phaseKeys ?? [];
  await ctx.db.patch(reply._id, {
    phases,
    phaseKeys: keys.includes(key) ? keys : [...keys, key],
    updatedAt: Date.now(),
  });
}

function hasCardFor(reply: Doc<"messages">, term: string): boolean {
  return (reply.phases ?? []).some(
    (phase) =>
      phase.kind === "fes_products" &&
      (phase.fes as StoreSearchResult | undefined)?.input.term.toLowerCase() === term.toLowerCase(),
  );
}

/** The stores answered on this reply, or the words are waiting for Search. */
function hasStores(reply: Doc<"messages">): boolean {
  return (reply.phases ?? []).some((phase) => {
    const output = phase.kind === "fes_products" ? (phase.fes as StoreSearchResult | undefined)?.output : undefined;
    return output?.status === "waiting" || Boolean(output?.stores.length);
  });
}

export const forReply = internalMutation({
  args: { ...attempt, contentOffset: v.number(), product: v.string(), quantity: v.number() },
  returns: decision,
  handler: async (
    ctx,
    { assistantId, streamId, userId, product, quantity, ...call },
  ): Promise<StoreSearchDecision> => {
    const found = await searchableReply(ctx, assistantId, userId);
    if (!found || !isOpenAttempt(found.reply, streamId)) return { kind: "off" };
    const { reply } = found;
    const words = chatTerm(product, await typedInChat(ctx, found));
    if (words.kind === "refuse") {
      await settle(ctx, reply, call, null);
      return words;
    }
    if (hasCardFor(reply, words.term)) {
      await settle(ctx, reply, call, null);
      return { kind: "same" };
    }
    const result = (output: StoreSearchOutput): StoreSearchResult => ({
      tool: STORE_SEARCH_TOOL_NAME,
      input: { term: words.term, quantity },
      output,
    });
    if (words.kind === "ask") {
      await settle(ctx, reply, call, { fes: result({ status: "waiting", notTyped: words.notTyped }) });
      return words;
    }
    if (!(await takeSearches(ctx, userId, STORES.length))) {
      await settle(ctx, reply, call, { error: TOO_MANY_SEARCHES });
      return { kind: "limit" };
    }
    await settle(ctx, reply, call, {
      toolCallId: call.toolCallId,
      fes: result({ status: "searched", stores: [], searchedAt: new Date().toISOString() }),
    });
    return words;
  },
});

export const answered = internalMutation({
  args: { ...attempt, stores: storeAnswers },
  returns: v.null(),
  handler: async (ctx, { assistantId, streamId, userId, toolCallId, stores }) => {
    // The chat may have been locked, or the reply stopped, since `forReply`.
    const found = await searchableReply(ctx, assistantId, userId);
    if (!found || !isOpenAttempt(found.reply, streamId)) return null;
    const phases = (found.reply.phases ?? []).map((phase) => {
      if (phase.kind !== "fes_products" || phase.toolCallId !== toolCallId) return phase;
      const { toolCallId: _call, ...card } = phase;
      const output: StoreSearchOutput = { status: "searched", stores, searchedAt: new Date().toISOString() };
      return { ...card, fes: { ...(card.fes as StoreSearchResult), output } };
    });
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
    return null;
  },
});

/** Leaves the product someone asked for in the search box at the end of the
 *  reply. Nothing is sent until they press Search. */
export const offer = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    userId: v.string(),
    contentOffset: v.number(),
    product: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { assistantId, streamId, userId, contentOffset, product }) => {
    const found = await searchableReply(ctx, assistantId, userId);
    if (!found || !isOpenAttempt(found.reply, streamId) || hasStores(found.reply)) return null;
    const words = chatTerm(product, await typedInChat(ctx, found));
    if (words.kind !== "send") return null;
    const fes: StoreSearchResult = {
      tool: STORE_SEARCH_TOOL_NAME,
      input: { term: words.term, quantity: 1 },
      output: { status: "waiting", notTyped: [] },
    };
    const phases = [...(found.reply.phases ?? []), { kind: "fes_products" as const, contentOffset, fes }];
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
    return null;
  },
});
