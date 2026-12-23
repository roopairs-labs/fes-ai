"use client";

import { useEffect, useRef } from "react";
import { IconBuildingStore, IconMapPinOff, IconPhoneFilled } from "@tabler/icons-react";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { cn } from "@/lib/utils";
import { CoveragePill } from "./coverage-pill";
import { evidenceText, formatMiles, hoursLine, telHref } from "./fes-format";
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
  onSelect,
  onOpenProfile,
}: {
  card: CompanyCard;
  index: number;
  selected: boolean;
  /** The map picked this row: bring it into view. */
  scrollIntoView: boolean;
  /** The location lookup finished with nothing to pin. */
  unmapped: boolean;
  onSelect: () => void;
  onOpenProfile: () => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const tel = telHref(card.phone);
  const meta = [card.place, formatMiles(card.miles), hoursLine(card.hours)].filter(Boolean).join(" · ");
  const claims = (card.evidence ?? []).filter(
    (evidence) => !card.listedBy.some((brand) => evidence.label === `Listed by ${brand}`),
  );
  const hasPills = card.listedBy.length > 0 || card.cfesa || claims.length > 0 || card.coverage;

  useEffect(() => {
    if (!selected || !scrollIntoView) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
  }, [selected, scrollIntoView]);

  return (
    <li
      ref={ref}
      data-slug={card.slug}
      data-selected={selected}
      className={cn(
        "group/row relative flex items-start gap-1 rounded-xl transition-colors duration-150",
        selected ? "bg-foreground/[0.06]" : "hover:bg-foreground/[0.03]",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-xl py-2.5 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          <span className="line-clamp-1 text-[14px]/5 font-medium tracking-tight" title={card.name}>
            {card.name}
          </span>
          <span className="line-clamp-2 text-[12.5px]/4 text-muted-foreground">{meta}</span>
          {unmapped && (
            <span className="flex items-center gap-1 text-[12px]/4 text-muted-foreground">
              <IconMapPinOff size={13} className="shrink-0" />
              Location not mapped
            </span>
          )}
          {hasPills && (
            <span className="mt-1 flex flex-wrap gap-1.5">
              {card.listedBy.map((brand) => (
                <FesPill key={brand} tone="green">
                  Listed by {brand}
                </FesPill>
              ))}
              {card.cfesa && <FesPill>CFESA member</FesPill>}
              {claims.map((evidence, i) => (
                <FesPill key={`${evidence.label}-${i}`} tone={evidence.assertedBy === "issuer" ? "green" : "muted"}>
                  {evidenceText(evidence)}
                </FesPill>
              ))}
              {card.coverage && <CoveragePill coverage={card.coverage} />}
            </span>
          )}
        </span>
      </button>

      <span className="flex shrink-0 items-center gap-0.5 py-1.5 pr-1.5">
        {tel ? (
          <a href={tel} aria-label={`Call ${card.phone}`} title={`Call ${card.phone}`} className={ICON_ACTION}>
            <IconPhoneFilled size={15} />
          </a>
        ) : (
          <span className="sr-only">No phone on file</span>
        )}
        <button type="button" onClick={onOpenProfile} aria-label="Open profile" title="Open profile" className={ICON_ACTION}>
          <IconBuildingStore size={16} />
        </button>
      </span>
    </li>
  );
}

const ICON_ACTION =
  "flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
