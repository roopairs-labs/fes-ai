"use client";

import { useState } from "react";
import { useAction, useConvexAuth } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@whirl/backend/convex/_generated/api";
import { PRODUCT_VENDOR_LABELS } from "@whirl/backend/convex/procurement/productUrl";
import type { Product, Store } from "@whirl/backend/convex/procurement/catalog";
import { Button } from "@/components/ui/button";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useView } from "@/lib/view";
import {
  SettingsCard,
  SettingsGroupHeader,
  SettingsSearchRow,
} from "../settings-rows";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
type Results =
  | { kind: "idle" | "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; items: Product[] };
const stores: Store[] = ["homedepot", "lowes", "amazon"];

export function StoreSearch() {
  const { isAuthenticated } = useConvexAuth();
  const { openOrders } = useView();
  const access = useWorkspaceModules();
  const canOrder = access.kind === "ready" && access.orders;
  const [store, setStore] = useState<Store>("homedepot");
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<Results>({ kind: "idle" });
  const search = useAction(api.storeSearch.products);
  if (!isAuthenticated) return null;
  const busy = results.kind === "loading";
  async function submit() {
    if (busy || term.trim().length < 2) return;
    setResults({ kind: "loading" });
    try {
      setResults({
        kind: "ready",
        items: await search({ store, term: term.trim() }),
      });
    } catch (error) {
      setResults({
        kind: "error",
        message:
          error instanceof ConvexError && typeof error.data === "string"
            ? error.data
            : "Search unavailable. Try again in a moment.",
      });
    }
  }
  return (
    <section aria-label="Stores">
      <SettingsGroupHeader
        title="Stores"
        description={canOrder
          ? "Compare public listings, then request a purchase. Sign in and pay on the store’s own site."
          : "Compare public listings. Open a product to check details on the store’s own site."}
        control={canOrder && (
          <Button variant="secondary" size="sm" onClick={openOrders}>
            Orders
          </Button>
        )}
      />
      <SettingsCard>
        <div className="flex flex-wrap items-center gap-2 px-3 py-3">
          {stores.map((key) => (
            <Button
              key={key}
              size="sm"
              disabled={busy}
              aria-pressed={store === key}
              variant={store === key ? "default" : "secondary"}
              onClick={() => {
                setStore(key);
                setResults({ kind: "idle" });
              }}
            >
              {PRODUCT_VENDOR_LABELS[key]}
            </Button>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="min-w-0">
            <SettingsSearchRow
              value={term}
              onChange={(value) => {
                setTerm(value.slice(0, 120));
                setResults({ kind: "idle" });
              }}
              placeholder={`Search ${PRODUCT_VENDOR_LABELS[store]}`}
              trailing={
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  disabled={term.trim().length < 2 || busy}
                >
                  {busy ? "Searching…" : "Search"}
                </Button>
              }
            />
          </fieldset>
        </form>
        <p
          className="px-4 py-2 text-xs text-muted-foreground"
          aria-live="polite"
        >
          {results.kind === "error"
            ? results.message
            : results.kind === "ready"
              ? results.items.length
                ? "Check model, pack size, fit and final price with the store. Listings are not verified matches."
                : "No matching product links. Try a different search."
              : "Search terms go to Zinc. Use a product or model number, not private information."}
        </p>
        {results.kind === "ready" &&
          results.items.map((product) => (
            <div
              key={product.url}
              className="flex flex-wrap items-center gap-3 p-4"
            >
              <a
                className="min-w-0 flex-1 basis-44 break-words text-sm font-medium hover:underline"
                target="_blank"
                rel="noopener noreferrer"
                href={product.url}
              >
                {product.title}
              </a>
              <span className="text-sm tabular-nums">
                {product.priceCents === null
                  ? "See store"
                  : usd.format(product.priceCents / 100)}
              </span>
              {canOrder && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const params = new URLSearchParams({
                      url: product.url,
                      qty: "1",
                      title: product.title.slice(0, 120),
                    });
                    window.history.pushState(null, "", `/orders#${params}`);
                  }}
                >
                  Request
                </Button>
              )}
            </div>
          ))}
      </SettingsCard>
      {canOrder && (
        <p className="mt-2 px-1 text-xs text-muted-foreground">
          Buying from Grainger? Paste a product link in Orders.
        </p>
      )}
    </section>
  );
}
