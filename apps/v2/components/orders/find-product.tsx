"use client";

import { useRef, useState } from "react";
import { useAction } from "convex/react";
import { flushSync } from "react-dom";
import { api } from "@whirl/backend/convex/_generated/api";
import { PRODUCT_VENDOR_LABELS } from "@whirl/backend/convex/procurement/productUrl";
import { listingsInOrder, priceText, storeNames, type Listing } from "@whirl/backend/convex/storeSearch/listings";
import { STORES, type StoreAnswer } from "@whirl/backend/convex/storeSearch/types";

import { plural } from "@/components/thread/fes/fes-format";
import { FesSkeleton } from "@/components/thread/fes/fes-ui";
import { StoreSearchBox } from "@/components/thread/store-search-box";
import { ProductList, ROW_BUTTON } from "@/components/thread/store-search-list";
import { cn } from "@/lib/utils";
import { orderErrorText } from "./order-errors";

/** The store search from chat, above the fields of a purchase request.
 *  Choosing a product hands it to the form. */
export function FindProduct({
  link,
  locked,
  onChoose,
}: {
  /** The product link in the form now, which the person can also edit. */
  link: string;
  /** The request is being sent. */
  locked: boolean;
  onChoose: (product: Listing) => void;
}) {
  const search = useAction(api.storeSearch.everyStore);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ term: string; stores: StoreAnswer[] } | null>(null);
  const [chosen, setChosen] = useState<Listing | null>(null);
  const note = useRef<HTMLParagraphElement>(null);

  const run = async (term: string) => {
    setBusy(true);
    setError(null);
    setFound(null);
    try {
      setFound({ term, stores: await search({ term }) });
    } catch (cause) {
      setError(orderErrorText(cause, "Couldn't search the stores. Try again, or paste a link below."));
    } finally {
      setBusy(false);
    }
  };

  /* The pressed button goes away with the list, so focus moves to the note. */
  const choose = (listing: Listing) => {
    flushSync(() => {
      onChoose(listing);
      setChosen(listing);
      setFound(null);
    });
    note.current?.focus();
  };

  return (
    <fieldset disabled={locked} className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Find a product</legend>
      <StoreSearchBox busy={busy} error={error} onSearch={(term) => void run(term)} />
      <p role="status" className="sr-only">
        {found && `${plural(listingsInOrder(found.stores).length, "product")} found`}
      </p>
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
      {!busy && !found && (
        <p ref={note} tabIndex={-1} className="text-[12px]/4 [overflow-wrap:anywhere] text-muted-foreground outline-none">
          {chosen && chosen.url === link ? (
            <>
              Chosen: <span className="font-medium text-foreground">{chosen.title}</span>,{" "}
              {PRODUCT_VENDOR_LABELS[chosen.store]}, {priceText(chosen.priceCents)}
            </>
          ) : (
            `Pressing Search sends only the words in the box, through Zinc, which searches ${storeNames(STORES)}.`
          )}
        </p>
      )}
    </fieldset>
  );
}
