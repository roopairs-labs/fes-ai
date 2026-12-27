"use client";

import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import { PRODUCT_VENDOR_LABELS } from "@whirl/backend/convex/procurement/productUrl";
import { priceText, storeNames, type Listing } from "@whirl/backend/convex/storeSearch/listings";
import { STORES, type StoreAnswer } from "@whirl/backend/convex/storeSearch/types";

import { FesSkeleton } from "@/components/thread/fes/fes-ui";
import { StoreSearchBox } from "@/components/thread/store-search-box";
import { ProductList, ROW_BUTTON } from "@/components/thread/store-search-list";
import { cn } from "@/lib/utils";
import { orderErrorText } from "./order-errors";

/** The first step of a purchase request: the store search from chat, for
 *  someone who doesn't have a product link yet. */
export function FindProduct({
  locked,
  onChoose,
}: {
  /** The request is being sent. */
  locked: boolean;
  onChoose: (product: Listing) => void;
}) {
  const search = useAction(api.storeSearch.everyStore);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ term: string; stores: StoreAnswer[] } | null>(null);
  const [chosen, setChosen] = useState<Listing | null>(null);

  const run = async (term: string) => {
    setBusy(true);
    setError(null);
    setFound(null);
    setChosen(null);
    try {
      setFound({ term, stores: await search({ term }) });
    } catch (cause) {
      setError(orderErrorText(cause, "Couldn't search the stores. Try again, or paste a link below."));
    } finally {
      setBusy(false);
    }
  };

  const choose = (listing: Listing) => {
    onChoose(listing);
    setFound(null);
    setChosen(listing);
  };

  return (
    <fieldset disabled={locked} className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Find a product</legend>
      <StoreSearchBox busy={busy} error={error} onSearch={(term) => void run(term)} />
      {busy && <FesSkeleton rows={3} label="Searching the stores" />}
      {found && (
        <ProductList
          term={found.term}
          stores={found.stores}
          action={(listing) => (
            <button
              type="button"
              aria-label={`Choose: ${listing.title}`}
              onClick={() => choose(listing)}
              className={cn(
                "justify-self-end rounded-2xl outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
                ROW_BUTTON,
              )}
            >
              Choose
            </button>
          )}
        />
      )}
      {chosen && <Chosen listing={chosen} />}
      {!busy && !found && !chosen && (
        <p className="text-[12px]/4 text-muted-foreground">
          Pressing Search sends only the words in the box, through Zinc, which searches {storeNames(STORES)}.
        </p>
      )}
    </fieldset>
  );
}

/** What was chosen. The list it was in is gone by then, so focus moves here. */
function Chosen({ listing: { title, store, priceCents } }: { listing: Listing }) {
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => note.current?.focus(), []);
  return (
    <p ref={note} tabIndex={-1} className="text-[13px]/5 [overflow-wrap:anywhere] outline-none">
      Chosen: <span className="font-medium">{title}</span> · {PRODUCT_VENDOR_LABELS[store]} · {priceText(priceCents)}
    </p>
  );
}
