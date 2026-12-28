"use client";

import { useEffect, useMemo } from "react";
import { motion } from "motion/react";
import { plainNotes } from "@whirl/backend/convex/fes/plainNotes";
import { askedBrand, countsTheList } from "@whirl/backend/convex/fes/provenance";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import {
  autoOpenMapPanel,
  openCompanyPanel,
  openMapPanel,
  useArtifactPanel,
} from "@/lib/artifact-panel";
import { cachedCompanyProfile, retryCompanyLocation } from "@/lib/fes-locations";
import { selectedSlugFor, selectMapCompany, useMapSelection } from "@/lib/fes-map-selection";
import { rise } from "@/lib/motion";
import { useChatIsOpen } from "@/lib/open-chat";
import { panelCoversChat } from "@/lib/panel-room";
import { listingRequestPrefill } from "@/components/requests/request-prefill";
import { EMPTY_LISTINGS, MORE_COMPANIES } from "./empty-copy";
import { cn } from "@/lib/utils";
import { WELL } from "./fes-ui";
import { ListingRow } from "./listing-row";
import { LocateCompanies } from "./map/locate-companies";
import { MapToggle } from "./map/map-toggle";
import { countLabel, mapViewFromListings, summarizeListings } from "./map/map-view";
import { useCompanyPoints } from "./map/use-company-points";
import { ResultNotes, whatToConfirm } from "./result-notes";
import { useShortList } from "./use-short-list";

/* The short results list for search_companies, nearby and find_by_brand,
   with a map of everybody in the side panel. A fresh search opens the map
   where it fits beside the list; elsewhere the Map button opens it. Server
   notes (filters the data couldn't answer) sit under the list instead of
   silently dropping results. */
export function ListingResults({
  result,
  animate,
  mapId = "fes-map",
  live = false,
  savedPhase,
}: {
  result: FesResultFor<"fes_listings">;
  animate: boolean;
  /** Stable id for this saved result's map. */
  mapId?: string;
  savedPhase?: string;
  /** The reply is still streaming, so this result just arrived. */
  live?: boolean;
}) {
  const { cards, heading, hasMore, ...summary } = summarizeListings(result);
  const notes = plainNotes(summary.notes, cards.length);
  const view = useMemo(() => mapViewFromListings(result, mapId, savedPhase), [result, mapId, savedPhase]);
  const points = useCompanyPoints(view);
  const selection = useMapSelection();
  const selected = selectedSlugFor(selection, view.id);
  const panel = useArtifactPanel();
  const mapOpen = panel.target?.kind === "map" && panel.target.view.id === view.id;
  const selectedIndex = cards.findIndex((card) => card.slug === selected);
  const { open, shown, canFold, toggle } = useShortList(cards, selectedIndex);
  const brand = askedBrand(result);
  const requestPrefill = useMemo(() => listingRequestPrefill(result), [result]);

  const chatIsOpen = useChatIsOpen();
  useEffect(() => {
    if (live && view.companies.length > 0 && !panelCoversChat() && chatIsOpen) autoOpenMapPanel(view);
  }, [live, view, chatIsOpen]);

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
      aria-label={heading}
    >
      {(live || mapOpen) && cards.length > 0 && <LocateCompanies view={view} />}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 flex-1 basis-40 text-[12.5px]/4 break-words text-muted-foreground">
          {heading} · {cards.length === 0 ? "no matches" : countLabel(view.companies)}
        </p>
        {cards.length > 0 && <MapToggle view={view} open={mapOpen} />}
      </div>

      {cards.length === 0 ? (
        <p className="text-[13.5px]/5">{EMPTY_LISTINGS}</p>
      ) : (
        <ol className={cn(WELL, "flex flex-col gap-0.5 p-1")}>
          {shown.map((card, i) => (
            <ListingRow
              key={card.slug}
              savedPhase={savedPhase}
              card={card}
              index={i + 1}
              selected={selected === card.slug}
              scrollIntoView={selection?.from === "map"}
              unmapped={points.get(card.slug) === null}
              lookupFailed={points.get(card.slug) === "failed"}
              askedBrand={brand}
              {...(requestPrefill ? { requestPrefill } : {})}
              onRetry={() => retryCompanyLocation(card.slug)}
              onSelect={() => {
                selectMapCompany({ viewId: view.id, slug: card.slug, from: "list" });
                if (!mapOpen) openMapPanel(view);
              }}
              onOpenProfile={() => openCompanyPanel(card.slug, cachedCompanyProfile(card.slug), view)}
            />
          ))}
        </ol>
      )}

      {canFold && (
        <button
          type="button"
          onClick={toggle}
          className="self-start rounded-full px-2 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {open ? "Show fewer" : `Show all ${cards.length}`}
        </button>
      )}

      {/* Coverage is only known to be missing when the search had a place. */}
      <ResultNotes
        line={whatToConfirm({
          hours: cards.some((card) => card.hours?.state !== "as_published"),
          area: cards.some((card) => card.coverage?.state === "unknown"),
        })}
        details={notes.filter(countsTheList)}
        notes={[...notes.filter((note) => !countsTheList(note)), ...(hasMore ? [MORE_COMPANIES] : [])]}
      />
    </motion.section>
  );
}
