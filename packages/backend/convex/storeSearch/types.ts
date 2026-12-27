import type { Product, Store } from "../procurement/catalog";

/* What a store search leaves on the reply, for its card. Only types are
   imported, so the web app can read this without the backend behind it. */

export const STORE_SEARCH_TOOL_NAME = "search_stores";

/** Every store a search asks, in the order they are shown. */
export const STORES: readonly Store[] = ["homedepot", "lowes", "amazon"];

/** The most products kept from one store. */
export const MAX_PER_STORE = 5;

export type StoreAnswer =
  | { store: Store; status: "ok"; products: Product[] }
  /** The store gave no usable answer, so its products are unknown. */
  | { store: Store; status: "failed" };

export type StoreSearchOutput =
  /** The words were sent. `stores` is empty until the answers are in, and
   *  stays empty when the reply ended first. */
  | { status: "searched"; stores: StoreAnswer[]; searchedAt: string }
  /** Nothing was sent: these words weren't typed by the person, who decides.
   *  `askedAt` is set while the stores answer a press of Search. */
  | { status: "waiting"; notTyped: string[]; askedAt?: number };

export type StoreSearchResult = {
  tool: typeof STORE_SEARCH_TOOL_NAME;
  /** `term` is exactly what the stores were sent, or what is waiting. */
  input: { term: string; quantity: number };
  output: StoreSearchOutput;
};
