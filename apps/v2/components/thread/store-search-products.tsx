"use client";

import { useMemo, useState } from "react";
import { IconExternalLink } from "@tabler/icons-react";
import { PRODUCT_VENDOR_LABELS } from "@whirl/backend/convex/procurement/productUrl";
import {
  listingsInOrder,
  priceText,
  storeNames,
  storeNotes,
  type Listing,
} from "@whirl/backend/convex/storeSearch/listings";
import { STORES, type StoreAnswer } from "@whirl/backend/convex/storeSearch/types";

import { cn } from "@/lib/utils";
import { plural, safeHref } from "./fes/fes-format";
import { WELL } from "./fes/fes-ui";
import { PurchaseReview, usePurchaseRequestsAllowed } from "./purchase-request-review";

const COLLAPSED_COUNT = 6;

/** What was searched, where, and how it went. */
export function SearchLine({ term, outcome }: { term?: string; outcome: string }) {
  return (
    <p className="text-[12.5px]/4 [overflow-wrap:anywhere] text-muted-foreground">
      {term && (
        <>
          <span className="text-foreground">“{term}”</span> at{" "}
        </>
      )}
      {storeNames(STORES)} · {outcome}
    </p>
  );
}

export function SentNote() {
  return (
    <p className="text-[12px]/4 text-muted-foreground">
      Only the words above were sent, through Zinc, which searches the stores.
    </p>
  );
}

/** The products a store search returned, and what it couldn't say: a store
 *  that didn't answer, a price that wasn't listed, fit and stock. */
export function StoreProducts({
  term,
  stores,
  quantity,
}: {
  /** Exactly what the stores were sent. */
  term: string;
  stores: readonly StoreAnswer[];
  quantity: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const canRequest = usePurchaseRequestsAllowed();
  const listings = useMemo(() => listingsInOrder(stores), [stores]);
  const unanswered = stores.every(({ status }) => status === "failed");
  const shown = expanded ? listings : listings.slice(0, COLLAPSED_COUNT);
  const outcome = unanswered
    ? "search not completed"
    : listings.length === 0
      ? "no matches"
      : plural(listings.length, "product");

  return (
    <>
      <SearchLine term={term} outcome={outcome} />

      {listings.length > 0 ? (
        <ul className={cn(WELL, "flex flex-col gap-0.5 p-1")}>
          {shown.map((listing) => (
            <ProductRow key={listing.url} listing={listing} quantity={quantity} canRequest={canRequest} />
          ))}
        </ul>
      ) : (
        <p className="text-[13.5px]/5">
          {unanswered
            ? "None of the stores answered, so nothing was found or ruled out. Ask again in a minute."
            : "No products found. Try the part number, or fewer words."}
        </p>
      )}

      {listings.length > COLLAPSED_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="self-start rounded-full px-2 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {expanded ? "Show fewer" : `Show all ${listings.length}`}
        </button>
      )}

      <div className="flex flex-col gap-0.5 text-[12px]/4 text-muted-foreground">
        {!unanswered && storeNotes(stores).map((note) => <p key={note}>{note}</p>)}
        <SentNote />
        {listings.length > 0 && (
          <p>
            Prices can change. Fit and stock aren&apos;t checked, so match the model and part number before you
            request one.
          </p>
        )}
      </div>
    </>
  );
}

function ProductRow({
  listing: { title, url, priceCents, store },
  quantity,
  canRequest,
}: {
  listing: Listing;
  quantity: number;
  canRequest: boolean;
}) {
  return (
    <li className="flex flex-col gap-1 rounded-xl px-3 py-2.5">
      <div className="flex items-start justify-between gap-4">
        <a
          href={safeHref(url) ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          className="min-w-0 rounded-sm text-[14px]/5 font-medium tracking-tight [overflow-wrap:anywhere] underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
          <IconExternalLink size={12} aria-hidden className="ml-1 inline-block align-[-1px] text-muted-foreground" />
        </a>
        <span
          className={cn(
            "shrink-0 text-[14px]/5 tabular-nums",
            priceCents === null && "text-[12.5px]/5 text-muted-foreground",
          )}
        >
          {priceText(priceCents)}
        </span>
      </div>
      {/* The store name and the button share a cell, so the request form opens
          below them at full width and neither one moves. */}
      <div className="grid *:col-start-1 *:row-start-1 [&_section]:max-w-none">
        <span className="z-[1] w-fit self-start text-[12.5px]/7 text-muted-foreground coarse:leading-9">
          {PRODUCT_VENDOR_LABELS[store]}
        </span>
        {canRequest && (
          <PurchaseReview
            item={{ url, title, qty: quantity }}
            label={`Request purchase: ${title}`}
            alignEnd
            className="h-7 bg-foreground/[0.06] px-3 text-[12.5px]/4 font-medium transition-colors duration-150 hover:bg-foreground/[0.1] aria-expanded:bg-foreground aria-expanded:text-background coarse:h-9"
          >
            Request purchase
          </PurchaseReview>
        )}
      </div>
    </li>
  );
}
