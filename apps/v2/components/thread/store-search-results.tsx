import type { ReactNode } from "react";
import { IconCheck, IconExternalLink, IconPlus, IconX } from "@tabler/icons-react";

import {
  listedPrice,
  MAX_COMPARE,
  sourceHost,
  storeLabel,
  type Listing,
} from "./store-search";

/* What a store search shows: the real results it returned, each one a
   link to its own listing, and a side-by-side of up to three picks. No
   value here is invented. A missing price reads "Check price", and fit,
   stock and pack size always read "Not verified" because nothing checked
   them. */

const ROW =
  "flex min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 bg-black/[0.035] dark:bg-white/[0.05]";

export function StoreResults({
  items,
  selected,
  onToggle,
}: {
  items: readonly Listing[];
  selected: readonly Listing[];
  onToggle: (listing: Listing) => void;
}) {
  const full = selected.length >= MAX_COMPARE;
  return (
    <ul aria-label="Store results" className="flex min-w-0 flex-col gap-1.5">
      {items.map((item) => {
        const picked = selected.some((s) => s.url === item.url);
        return (
          <li key={item.url} className={ROW}>
            <div className="min-w-0 flex-1">
              <SourceLink listing={item} className="line-clamp-2 text-[13px]/4.5 font-medium" />
              <div className="mt-0.5 truncate text-[11.5px]/[15px] text-muted-foreground">
                {storeLabel(item.store)} · {sourceHost(item.url)}
              </div>
            </div>
            <span className="shrink-0 text-[13px] tabular-nums">{listedPrice(item.priceCents)}</span>
            <button
              type="button"
              aria-pressed={picked}
              disabled={!picked && full}
              aria-label={`${picked ? "Remove from" : "Add to"} comparison: ${item.title}`}
              onClick={() => onToggle(item)}
              className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-black/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:bg-foreground aria-pressed:text-background coarse:h-9 coarse:px-3 dark:hover:bg-white/[0.08]"
            >
              {picked ? <IconCheck size={13} /> : <IconPlus size={13} />}
              {picked ? "Comparing" : "Compare"}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const UNVERIFIED: readonly string[] = ["Fit", "Stock", "Pack size"];

export function StoreComparison({
  selected,
  onRemove,
  renderReview,
}: {
  selected: readonly Listing[];
  onRemove: (listing: Listing) => void;
  /** The "review this selection" control, supplied by the caller. */
  renderReview: (listing: Listing) => ReactNode;
}) {
  if (selected.length === 0) return null;
  return (
    <section aria-label="Comparison" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[12px] font-medium text-muted-foreground">
        Comparing {selected.length} of {MAX_COMPARE}
      </h3>
      <ul className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
        {selected.map((item) => (
          <li
            key={item.url}
            className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-surface p-2.5 has-[[aria-expanded=true]]:col-span-full"
          >
            <div className="flex min-w-0 items-start gap-1.5">
              <SourceLink listing={item} className="line-clamp-3 min-w-0 flex-1 text-[13px]/4.5 font-medium" />
              <button
                type="button"
                aria-label={`Remove from comparison: ${item.title}`}
                onClick={() => onRemove(item)}
                className="-mt-0.5 -mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-black/[0.06] hover:text-foreground coarse:size-9 dark:hover:bg-white/[0.08]"
              >
                <IconX size={13} />
              </button>
            </div>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]/4">
              <dt className="text-muted-foreground">Price</dt>
              <dd className="text-right tabular-nums">
                {item.priceCents === null ? (
                  "Check price"
                ) : (
                  <>
                    {listedPrice(item.priceCents)}{" "}
                    <span className="text-muted-foreground">listed</span>
                  </>
                )}
              </dd>
              {UNVERIFIED.map((label) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-right text-muted-foreground">Not verified</dd>
                </div>
              ))}
              <dt className="text-muted-foreground">Source</dt>
              <dd className="truncate text-right">
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline-offset-2 hover:underline"
                >
                  {storeLabel(item.store)}
                </a>
              </dd>
            </dl>
            <div className="mt-auto">{renderReview(item)}</div>
          </li>
        ))}
      </ul>
      <p className="text-[11.5px]/[15px] text-muted-foreground">
        Prices are what each store listed and can change. Fit, stock and pack
        size aren&apos;t verified, so check them on the store&apos;s page.
        Reviewing a pick doesn&apos;t buy anything.
      </p>
    </section>
  );
}

function SourceLink({ listing, className }: { listing: Listing; className: string }) {
  return (
    <a
      href={listing.url}
      target="_blank"
      rel="noopener noreferrer"
      title={listing.title}
      className={`${className} break-words underline-offset-2 [overflow-wrap:anywhere] hover:underline`}
    >
      {listing.title}
      <IconExternalLink size={11} aria-hidden className="ml-1 inline-block align-[-1px] text-muted-foreground" />
    </a>
  );
}
