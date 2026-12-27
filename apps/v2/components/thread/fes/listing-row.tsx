"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { IconBuildingStore, IconMapPinOff, IconPhoneFilled, IconRefresh } from "@tabler/icons-react";
import { otherBrandListings } from "@whirl/backend/convex/fes/provenance";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { RequestServiceButton } from "@/components/requests/request-service-button";
import type { RequestPrefill } from "@/components/requests/request-service-form";
import { cn } from "@/lib/utils";
import { CoveragePill } from "./coverage-pill";
import { evidenceText, formatMiles, formatPhone, hoursLine, telHref } from "./fes-format";
import { FesPill } from "./fes-ui";

/* One Service Company in the short results list: number (matching its map
   pin), name, place and miles, hours as published, why it showed up, and
   two small actions. The row itself highlights the company on the map. */
export function ListingRow({
  card,
  index,
  selected,
  scrollIntoView,
  unmapped,
  lookupFailed = false,
  askedBrand = null,
  onRetry,
  onSelect,
  onOpenProfile,
  requestPrefill,
  savedPhase,
}: {
  card: CompanyCard;
  /** What the search knew (brand), for the Request service form. */
  requestPrefill?: RequestPrefill;
  savedPhase?: string;
  /** The brand this search was for: a listing by another brand says so. */
  askedBrand?: string | null;
  index: number;
  selected: boolean;
  /** The map picked this row: bring it into view. */
  scrollIntoView: boolean;
  /** The location lookup finished with nothing to pin. */
  unmapped: boolean;
  /** The location lookup itself failed (not the same as no location on file). */
  lookupFailed?: boolean;
  onRetry?: () => void;
  onSelect: () => void;
  onOpenProfile: () => void;
}) {
  const meta = [card.place, formatMiles(card.miles), hoursLine(card.hours)].filter(Boolean).join(" · ");
  const claims = (card.evidence ?? []).filter(
    (evidence) => !card.listedBy.some((brand) => evidence.label === `Listed by ${brand}`),
  );
  const hasPills = card.listedBy.length > 0 || card.cfesa || claims.length > 0 || card.coverage;
  const otherBrand = otherBrandListings(card, askedBrand);

  return (
    <ResultRow
      rowKey={card.slug}
      name={card.name}
      meta={meta}
      index={index}
      selected={selected}
      scrollIntoView={scrollIntoView}
      unmapped={unmapped}
      lookupFailed={lookupFailed}
      {...(onRetry ? { onRetry } : {})}
      onSelect={onSelect}
      pills={
        hasPills ? (
          <>
            {card.listedBy.map((brand) => (
              <FesPill key={brand} tone={otherBrand.includes(brand) ? "muted" : "green"}>
                Listed by {brand}
              </FesPill>
            ))}
            {otherBrand.length > 0 && askedBrand && (
              <span className="basis-full text-[12px]/4 text-muted-foreground">
                This listing is for {otherBrand.join(", ")}, not {askedBrand}.
              </span>
            )}
            {card.cfesa && <FesPill>CFESA member</FesPill>}
            {claims.map((evidence, i) => (
              <FesPill key={`${evidence.label}-${i}`} tone={evidence.assertedBy === "issuer" ? "green" : "muted"}>
                {evidenceText(evidence)}
              </FesPill>
            ))}
            {card.coverage && <CoveragePill coverage={card.coverage} />}
          </>
        ) : null
      }
      actions={
        <>
          <CallAction phone={card.phone} />
          <RequestServiceButton
            savedPhase={savedPhase}
            companyId={card.slug}
            company={{
              name: card.name,
              slug: card.slug,
              source: "fes",
              ...(card.phone ? { phone: card.phone } : {}),
              ...(card.listedBy.length > 0 ? { sourceLabel: `Listed by ${card.listedBy.join(", ")}` } : {}),
            }}
            {...(requestPrefill ? { prefill: requestPrefill } : {})}
          />
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label={`Open profile for ${card.name}`}
            title="Open profile"
            className={ICON_ACTION}
          >
            <IconBuildingStore size={16} />
            <span className="sr-only">Profile</span>
          </button>
        </>
      }
    />
  );
}

/* The row shell every short results list shares (FES Directory listings and
   public locator rows), so both read the same and both drive the map. The
   actions are icons at the end of the row, named on hover. On a narrow or
   touch screen they sit under the company instead and show their names.

   A map opened beside the chat in a mid-size window leaves the list little
   room. In a row under 22rem the icons go under the company too, instead of
   taking a third of its width. Under 16rem the text also stops at two lines,
   or every row would turn into a tall strip of letters, and under 9rem the
   icons need the indent's width. */
export function ResultRow({
  rowKey,
  name,
  meta,
  index,
  selected,
  scrollIntoView,
  unmapped,
  lookupFailed = false,
  onRetry,
  onSelect,
  pills,
  actions,
}: {
  rowKey: string;
  name: string;
  meta: string;
  index: number;
  selected: boolean;
  scrollIntoView: boolean;
  unmapped: boolean;
  lookupFailed?: boolean;
  onRetry?: () => void;
  onSelect: () => void;
  pills: ReactNode;
  actions: ReactNode;
}) {
  const ref = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (!selected || !scrollIntoView) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [selected, scrollIntoView]);

  return (
    <li
      ref={ref}
      data-slug={rowKey}
      data-selected={selected}
      className={cn(
        "group/row @container relative flex flex-wrap items-start gap-x-1 rounded-xl transition-colors duration-150",
        selected ? "bg-foreground/[0.06]" : "hover:bg-foreground/[0.03]",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 basis-40 items-start gap-2.5 rounded-xl py-2.5 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:pr-2.5 coarse:pr-2.5 @min-[9rem]:@max-[22rem]:pr-2.5"
      >
        <span
          className={cn(
            "mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-[11px]/none font-semibold tabular-nums transition-colors duration-150",
            selected ? "bg-foreground text-surface" : "bg-foreground/[0.07] text-foreground/80",
          )}
        >
          {index}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[14px]/5 font-medium tracking-tight break-words md:@max-3xs:line-clamp-2" title={name}>
            {name}
          </span>
          {meta && (
            <span className="text-[12.5px]/4 break-words text-muted-foreground md:@max-3xs:line-clamp-2">{meta}</span>
          )}
          {lookupFailed ? (
            <span className="flex items-center gap-1 text-[12px]/4 text-muted-foreground">
              <IconMapPinOff size={13} className="shrink-0" />
              Couldn&apos;t look up the location.
            </span>
          ) : (
            unmapped && (
              <span className="flex items-center gap-1 text-[12px]/4 text-muted-foreground">
                <IconMapPinOff size={13} className="shrink-0" />
                Location not mapped
              </span>
            )
          )}
          {pills && <span className="mt-1 flex flex-wrap gap-1.5">{pills}</span>}
        </span>
      </button>

      <span
        className={cn(
          "flex flex-wrap items-center gap-0.5 py-1.5 pr-1.5",
          "@min-[9rem]:@max-[22rem]:-mt-0.5 @min-[9rem]:@max-[22rem]:basis-full @min-[9rem]:@max-[22rem]:pt-0 @min-[9rem]:@max-[22rem]:pl-8",
          "max-md:-mt-0.5 max-md:basis-full max-md:pt-0 max-md:pl-8 max-md:[&_:is(a,button)_.sr-only]:not-sr-only",
          "coarse:@3xs:-mt-0.5 coarse:@3xs:basis-full coarse:@3xs:pt-0 coarse:@3xs:pl-8 coarse:@3xs:[&_:is(a,button)_.sr-only]:not-sr-only",
        )}
      >
        {lookupFailed && onRetry && (
          <button
            type="button"
            onClick={onRetry}
            aria-label={`Try again to look up the location of ${name}`}
            title="Try again"
            className={ICON_ACTION}
          >
            <IconRefresh size={15} />
            <span className="sr-only">Try again</span>
          </button>
        )}
        {actions}
      </span>
    </li>
  );
}

/** The call link, or the number itself when it can't be dialed from a link. */
export function CallAction({ phone }: { phone: string | null }) {
  const number = phone && formatPhone(phone);
  if (!number) return <span className="sr-only">No phone on file</span>;
  const tel = telHref(phone);
  return tel ? (
    <a href={tel} aria-label={`Call ${number}`} title={`Call ${number}`} className={ICON_ACTION}>
      <IconPhoneFilled size={15} />
      <span className="sr-only">Call</span>
    </a>
  ) : (
    <span className="px-2 text-[12.5px]/4 text-muted-foreground">{number}</span>
  );
}

/** One action on a row: an icon, then its name in an `sr-only` span, which
 *  ResultRow shows where there is no hover. */
export const ICON_ACTION =
  "flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:px-2 coarse:px-2";
