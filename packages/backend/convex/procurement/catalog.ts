import { z } from "zod";
import { readTextCapped } from "../inference/urlSafety";
import { parseProductUrl } from "./productUrl";

const response = z.object({
  result: z.object({
    isError: z.literal(false).optional(),
    structuredContent: z.object({ results: z.array(z.unknown()).max(100) }),
  }),
});
const listing = z.object({
  title: z.string().trim().min(1).max(500),
  url: z.string().max(2048),
  price_cents: z.number().int().positive().nullish(),
});
const hosts = {
  homedepot: "www.homedepot.com",
  lowes: "www.lowes.com",
  amazon: "www.amazon.com",
};
export type Store = keyof typeof hosts;
export type Product = { title: string; url: string; priceCents: number | null };

/** The longest title a purchase request takes. */
const MAX_TITLE = 160;

/** A seller's title as one line, without characters that don't show, and
 *  never cut through an emoji: half of one makes a save fail. */
function plainTitle(title: string): string {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").replace(/\p{C}+/gu, "").trim();
  return line.slice(0, MAX_TITLE).replace(/[\uD800-\uDBFF]$/, "");
}

export function readCatalog(raw: string, store: Store): Product[] {
  const payload =
    raw
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice(6) ?? raw;
  const parsed = response.parse(JSON.parse(payload));
  const rows = new Map<string, Product>();
  for (const item of parsed.result.structuredContent.results) {
    const result = listing.safeParse(item);
    if (!result.success) continue;
    const title = plainTitle(result.data.title);
    const product = parseProductUrl(result.data.url);
    if (
      !title ||
      !product ||
      new URL(product.url).hostname !== hosts[store] ||
      rows.has(product.url)
    )
      continue;
    rows.set(product.url, {
      title,
      url: product.url,
      priceCents: result.data.price_cents ?? null,
    });
  }
  return [...rows.values()];
}

export async function searchCatalog(
  query: string,
  store: Store,
  stop?: AbortSignal,
): Promise<Product[]> {
  stop?.throwIfAborted();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  const timer = setTimeout(cancel, 15_000);
  stop?.addEventListener("abort", cancel);
  try {
    const res = await fetch("https://mcp.zinc.com/mcp", {
      method: "POST",
      redirect: "error",
      signal: abort.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search-products",
          arguments: { query, retailers: [store] },
        },
      }),
    });
    if (!res.ok) throw new Error("Catalog unavailable");
    return readCatalog(await readTextCapped(res), store);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener("abort", cancel);
  }
}
