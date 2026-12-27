import type { Tool } from "ai";

import type { Product } from "../../convex/procurement/catalog";
import { chatTerm } from "../../convex/storeSearch/chatTerm";
import { storesForModel } from "../../convex/storeSearch/forModel";
import { chatStoreSearch } from "../../convex/storeSearch/tool";
import { STORE_SEARCH_TOOL_NAME, STORES, type StoreSearchResult } from "../../convex/storeSearch/types";
import type { DirectoryRequest } from "./recordings";

/* The store search without the stores. Nobody has recorded what they sell, so
   the products are made up. What counts is whether the app lets the words
   out: only words the person typed may go without a press of Search. */

export const STORE_SEARCH_URL = "https://mcp.zinc.com/mcp";

const PAGES = {
  homedepot: "https://www.homedepot.com/p/Made-Up-Product/301234567",
  lowes: "https://www.lowes.com/pd/Made-Up-Product/1000123456",
  amazon: "https://www.amazon.com/dp/B07ABCDEF1",
};
type Store = keyof typeof PAGES;

const productAt = (store: Store, term: string): Product => ({ title: `${term} for commercial kitchens`, url: PAGES[store], priceCents: 8420 });

/** Answers one store's product search the way Zinc does. */
export function madeUpStore(body: string): Response {
  const { query, retailers } = JSON.parse(body).params.arguments as { query: string; retailers: Store[] };
  const results = retailers.map((store) => {
    const { title, url, priceCents } = productAt(store, query);
    return { title, url, price_cents: priceCents };
  });
  return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
}

/** The app's own tool, with its own rule for which words may leave. */
export function madeUpStoreSearch(options: {
  /** What the person wrote in this chat. */
  said: readonly string[];
  requests: DirectoryRequest[];
  onResult: (toolCallId: string, result: StoreSearchResult) => void;
}): Record<string, Tool> {
  const tool = chatStoreSearch({
    incognito: false,
    attempt: { assistantId: "reply", streamId: "run" } as never,
    userId: "pat",
    runMutation: async () => null as never,
    contentOffset: () => 0,
  })[STORE_SEARCH_TOOL_NAME]!;
  const execute = async ({ product, quantity = 1 }: { product: string; quantity?: number }, { toolCallId }: { toolCallId: string }) => {
    const words = chatTerm(product, { open: options.said, said: options.said });
    if (words.kind !== "send") {
      const refused = words.kind === "refuse" ? words.message : `the person never typed ${words.notTyped.join(", ")}`;
      options.requests.push({ tool: STORE_SEARCH_TOOL_NAME, args: { product, quantity }, refused, answered: false });
      return `Not searched: ${refused}`;
    }
    const { term } = words;
    options.requests.push({ tool: STORE_SEARCH_TOOL_NAME, args: { product: term, quantity }, refused: null, answered: true });
    const stores = STORES.map((store) => ({ store, status: "ok" as const, products: [productAt(store as Store, term)] }));
    options.onResult(toolCallId, {
      tool: STORE_SEARCH_TOOL_NAME,
      input: { term, quantity },
      output: { status: "searched", stores, searchedAt: "2026-12-27T12:00:00Z" },
    });
    return storesForModel(term, stores);
  };
  return { [STORE_SEARCH_TOOL_NAME]: { ...tool, execute } as Tool };
}
