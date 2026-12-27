import { api, internal } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const OF_THE_CALLER = { ownOnly: ["userId"] };
const TERM = "fan motor";

/** Looking for a part in stores, from the search box or from a card in a chat. */
export const storeSearch = defineArea({
  files: ["storeSearch", "storeSearch/card"],

  async seed(ctx, { company, tag, workspaceId, me, thread }) {
    const { audience } = (await ctx.db.get(thread))!;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };
    const chat = await ctx.db.insert("threads", { ...own, title: `Fan motor, ${me.name}`, workspaceId, audience });
    const waitingFor = `${tag} fan motor`;
    const askedFor = `${tag} door gasket`;
    const card = (term: string, askedAt?: number) => ({
      kind: "fes_products" as const,
      fes: { tool: "search_stores", input: { term, quantity: 1 }, output: { status: "waiting", notTyped: [term], askedAt } },
    });
    const reply = await ctx.db.insert("messages", {
      ...own, threadId: chat, role: "assistant", content: "Check the words, then press Search.", status: "complete",
      phases: [card(waitingFor), card(askedFor, NOW)],
    });
    // Everyone gets 12 searches a minute, and Acme's people have used more of theirs.
    await ctx.db.insert("storeSearchQuota", { userId: me.userId, start: NOW, count: company === "Acme" ? 6 : 3 });
    return { reply, waitingFor, askedFor };
  },

  // No store can be reached from here, so a search that is let through says so.
  cases: (on) => [
    on.action(api.storeSearch.products, () => ({ term: TERM, store: "homedepot" }), { acmeIsRefused: "Store search is unavailable" }),
    on.action(api.storeSearch.everyStore, () => ({ term: TERM }), { acmeIsRefused: "None of the stores answered" }),
    on.action(api.storeSearch.fromCard, (side) => ({ messageId: side.reply, waitingFor: side.waitingFor, term: TERM }), {
      acmeIsRefused: "None of the stores answered",
    }),
    on.mutation(
      internal.storeSearch.card.start,
      (side) => ({ userId: side.me.userId, messageId: side.reply, waitingFor: side.waitingFor }),
      OF_THE_CALLER,
    ),
    on.mutation(
      internal.storeSearch.card.fill,
      (side) => ({
        userId: side.me.userId, messageId: side.reply, waitingFor: side.askedFor, askedAt: NOW, term: TERM,
        stores: [{ store: "lowes", status: "failed" }],
      }),
      OF_THE_CALLER,
    ),
  ],

  exempt: {
    "storeSearch:takeSearch": "Internal. everyStore and products pass their own caller.",
  },
});
