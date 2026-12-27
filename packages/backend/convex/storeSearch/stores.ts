import { searchCatalog } from "../procurement/catalog";
import { MAX_PER_STORE, STORES, type StoreAnswer } from "./types";

/** Asks every store for one product at once. A store that fails is listed as
 *  failed, and the other stores' products still count. */
export async function askStores(term: string, stop?: AbortSignal): Promise<StoreAnswer[]> {
  return await Promise.all(
    STORES.map(async (store): Promise<StoreAnswer> => {
      try {
        const products = await searchCatalog(term, store, stop);
        return { store, status: "ok", products: products.slice(0, MAX_PER_STORE) };
      } catch {
        return { store, status: "failed" };
      }
    }),
  );
}
