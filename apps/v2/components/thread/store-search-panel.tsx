"use client";

import { useRef, useState } from "react";
import { IconBuildingStore, IconSearch, IconX } from "@tabler/icons-react";
import { useAction, useConvexAuth } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { orderErrorText } from "@/components/orders/order-errors";
import { useIncognitoState } from "@/lib/incognito";
import { useIsThreadOpen } from "@/lib/locked/keyring";
import { useKnownLocked } from "@/lib/locked/locked-ids";
import { useView } from "@/lib/view";
import { purchaseRequestsAllowed } from "./purchase-request-cta";
import { ReviewPurchase } from "./purchase-request-review";
import {
  checkTerm,
  STORES,
  storeLabel,
  toggleSelection,
  toListings,
  type Listing,
  type Store,
} from "./store-search";
import { StoreComparison, StoreResults } from "./store-search-results";

/* "Find in stores" under a user's own shopping prompt. The button is the
   opt-in: nothing is searched until the person types a product name or
   model number into the panel and presses Search, and only that term goes
   to the store search. The prompt itself is never sent.

   Same gate as purchase-request links: signed in, a saved thread of your
   own on its route, not incognito, not locked. The server additionally
   requires team membership. All state lives in the panel, keyed by the
   thread, so leaving the thread route (Orders, Settings, home) unmounts it
   and drops the term, results and picks. Nothing is saved anywhere. */

export function StoreSearchEntry({ qty }: { qty: number }) {
  const { isAuthenticated } = useConvexAuth();
  const incognito = useIncognitoState();
  const { threadId } = useView();
  const knownLocked = useKnownLocked(threadId);
  const lockOpen = useIsThreadOpen(threadId);
  const allowed = purchaseRequestsAllowed({
    isAuthenticated,
    incognito: incognito.enabled,
    threadId,
    locked: knownLocked || lockOpen,
  });
  if (!allowed) return null;
  return <StoreSearchToggle key={threadId} qty={qty} />;
}

function StoreSearchToggle({ qty }: { qty: number }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-black/[0.05] px-3 text-[12.5px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-black/[0.08] hover:text-foreground coarse:h-9 dark:bg-white/[0.06] dark:hover:bg-white/[0.09]"
      >
        <IconBuildingStore size={14} />
        Find in stores
      </button>
    );
  }
  return <StoreSearchPanel qty={qty} onClose={() => setOpen(false)} />;
}

type Search =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; store: Store; term: string; items: Listing[] };

function StoreSearchPanel({ qty, onClose }: { qty: number; onClose: () => void }) {
  const search = useAction(api.storeSearch.products);
  const [store, setStore] = useState<Store>("homedepot");
  const [term, setTerm] = useState("");
  const [result, setResult] = useState<Search>({ kind: "idle" });
  const [selected, setSelected] = useState<Listing[]>([]);
  const latest = useRef(0);
  const busy = result.kind === "loading";

  async function submit() {
    if (busy) return;
    const check = checkTerm(term);
    if (!check.ok) {
      setResult({ kind: "error", message: check.message });
      return;
    }
    const ticket = ++latest.current;
    const asked = store;
    setResult({ kind: "loading" });
    try {
      const products = await search({ store: asked, term: check.term });
      if (ticket !== latest.current) return;
      setResult({ kind: "ready", store: asked, term: check.term, items: toListings(products, asked) });
    } catch (error) {
      if (ticket !== latest.current) return;
      setResult({
        kind: "error",
        message: orderErrorText(error, "Store search is unavailable. Try again or paste a product link."),
      });
    }
  }

  function reset() {
    latest.current++;
    setResult({ kind: "idle" });
  }

  return (
    <section
      aria-label="Find in stores"
      className="flex w-full max-w-full min-w-0 flex-col gap-2.5 rounded-2xl border border-border bg-surface p-3 text-left sm:max-w-[85%] sm:min-w-[22rem]"
    >
      <div className="flex items-center gap-2">
        <IconBuildingStore size={15} className="shrink-0 text-muted-foreground" />
        <h2 className="flex-1 text-[13px] font-medium">Find in stores</h2>
        <button
          type="button"
          aria-label="Close store search"
          onClick={onClose}
          className="-mr-1 flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-black/[0.06] hover:text-foreground coarse:size-9 dark:hover:bg-white/[0.08]"
        >
          <IconX size={15} />
        </button>
      </div>

      <div role="group" aria-label="Store" className="flex flex-wrap gap-1.5">
        {STORES.map((key) => (
          <button
            key={key}
            type="button"
            disabled={busy}
            aria-pressed={store === key}
            onClick={() => {
              setStore(key);
              reset();
            }}
            className="h-7 cursor-pointer rounded-full px-3 text-[12.5px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-black/[0.06] hover:text-foreground disabled:opacity-50 aria-pressed:bg-foreground aria-pressed:text-background coarse:h-9 dark:hover:bg-white/[0.08]"
          >
            {storeLabel(key)}
          </button>
        ))}
      </div>

      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl bg-black/[0.04] px-2.5 focus-within:ring-2 focus-within:ring-ring/40 dark:bg-white/[0.06]">
          <IconSearch size={14} className="shrink-0 text-muted-foreground" />
          <span className="sr-only">Product name or model number</span>
          <input
            value={term}
            maxLength={120}
            autoComplete="off"
            enterKeyHint="search"
            disabled={busy}
            placeholder="Product name or model number"
            onChange={(event) => {
              setTerm(event.target.value);
              if (result.kind !== "idle") reset();
            }}
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-[13px]"
          />
        </label>
        <button
          type="submit"
          disabled={busy || term.trim().length < 2}
          className="h-9 shrink-0 cursor-pointer rounded-xl bg-foreground px-3 text-[13px] font-medium text-background transition-opacity duration-150 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? "Searching…" : "Search"}
        </button>
      </form>

      <p aria-live="polite" className="text-[11.5px]/[15px] text-muted-foreground">
        {result.kind === "error"
          ? result.message
          : result.kind === "ready"
            ? result.items.length > 0
              ? `${storeLabel(result.store)} results for “${result.term}”. Pick up to 3 to compare.`
              : `No ${storeLabel(result.store)} results for “${result.term}”. Try another term or store.`
            : "Only this search term goes to Zinc, not your chat. Use a product name or model number, not private information."}
      </p>

      {result.kind === "ready" && result.items.length > 0 && (
        <StoreResults
          items={result.items}
          selected={selected}
          onToggle={(listing) => setSelected((prev) => toggleSelection(prev, listing))}
        />
      )}

      <StoreComparison
        selected={selected}
        onRemove={(listing) => setSelected((prev) => toggleSelection(prev, listing))}
        renderReview={(listing) => (
          <ReviewPurchase url={listing.url} title={listing.title.slice(0, 120)} qty={qty}>
            Review request
          </ReviewPurchase>
        )}
      />
    </section>
  );
}
