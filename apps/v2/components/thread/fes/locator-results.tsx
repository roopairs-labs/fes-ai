"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import { IconExternalLink } from "@tabler/icons-react";
import {
  allSourcesFailed,
  type LocatorListing,
  type LocatorResult,
  type LocatorSourceStatus,
} from "@whirl/backend/convex/fes/locatorTypes";

import { autoOpenMapPanel, openMapPanel, useArtifactPanel } from "@/lib/artifact-panel";
import { selectedSlugFor, selectMapCompany, useMapSelection } from "@/lib/fes-map-selection";
import { rise } from "@/lib/motion";
import { RequestServiceButton } from "@/components/requests/request-service-button";
import { locatorRequestPrefill } from "@/components/requests/request-prefill";
import type { RequestPrefill } from "@/components/requests/request-service-form";
import { cn } from "@/lib/utils";
import { formatMiles, plural, safeHref, telHref } from "./fes-format";
import { FesPill, WELL } from "./fes-ui";
import { CallAction, ICON_ACTION, ResultRow } from "./listing-row";
import { MapToggle } from "./map/map-toggle";
import { mapViewFromLocator, plainDashes, uniqueLocatorRows } from "./map/map-view";

const COLLAPSED_COUNT = 6;
const WIDE_SCREEN = "(min-width: 768px)";

/* Service Companies from public manufacturer locators and CFESA, in the same
   numbered rows as FES Directory listings, with the same map in the side
   panel when the source gave coordinates. They are not directory records,
   so there is no profile to open: the row links to the source page instead.
   The label says exactly who listed the company ("Listed by <manufacturer>"
   or "Per CFESA"), and coverage and hours read "not confirmed" because no
   locator publishes them. */
export function LocatorResults({
  result,
  animate,
  mapId = "fes-locator-map",
  live = false,
  savedPhase,
}: {
  result: LocatorResult;
  animate: boolean;
  /** Stable id for this saved result's map. */
  mapId?: string;
  savedPhase?: string;
  /** The reply is still streaming, so this result just arrived. */
  live?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { output } = result;
  const rows = useMemo(() => uniqueLocatorRows(output.results), [output.results]);
  const failed = rows.length === 0 && allSourcesFailed(output.sources);
  const view = useMemo(() => mapViewFromLocator(result, mapId), [result, mapId]);
  const mappable = view.companies.some((company) => company.point);
  const selection = useMapSelection();
  const selected = selectedSlugFor(selection, view.id);
  const panel = useArtifactPanel();
  const mapOpen = panel.target?.kind === "map" && panel.target.view.id === view.id;
  const selectedIndex = rows.findIndex((row) => row.id === selected);
  const showAll = expanded || selectedIndex >= COLLAPSED_COUNT;
  const shown = showAll ? rows : rows.slice(0, COLLAPSED_COUNT);
  const heading = view.heading;
  const requestPrefill = useMemo(() => locatorRequestPrefill(result), [result]);

  useEffect(() => {
    if (!live || !mappable) return;
    if (window.matchMedia(WIDE_SCREEN).matches) autoOpenMapPanel(view);
  }, [live, mappable, view]);

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
      aria-label={heading}
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-[12.5px]/4 text-muted-foreground">
          {heading} · {failed ? "search not completed" : rows.length === 0 ? "no matches" : plural(rows.length, "Service Company", "Service Companies")}
          {" · "}from public locators, not FES Directory
        </p>
        {mappable && <MapToggle view={view} open={mapOpen} />}
      </div>

      {failed ? (
        <p className="text-[13.5px]/5">
          The search could not be completed. Every source that was checked failed, so nothing was found or ruled out.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-[13.5px]/5">No Service Companies found in these locators.</p>
      ) : (
        <ol className={cn(WELL, "flex flex-col gap-0.5 p-1")}>
          {shown.map((row, i) => (
            <LocatorRow
              key={row.id}
              savedPhase={savedPhase}
              row={row}
              index={i + 1}
              selected={selected === row.id}
              scrollIntoView={selection?.from === "map"}
              unmapped={!view.companies[i]?.point}
              {...(requestPrefill ? { requestPrefill } : {})}
              onSelect={() => {
                selectMapCompany({ viewId: view.id, slug: row.id, from: "list" });
                if (mappable && !mapOpen) openMapPanel(view);
              }}
            />
          ))}
        </ol>
      )}

      {rows.length > COLLAPSED_COUNT && (
        <button
          type="button"
          onClick={() => {
            if (showAll && selectedIndex >= COLLAPSED_COUNT) selectMapCompany(null);
            setExpanded(!showAll);
          }}
          className="self-start rounded-full px-2 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {showAll ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}

      <ul className="flex flex-col gap-0.5 text-[12px]/4 text-muted-foreground">
        {sourceLines(output.sources).map((line) => (
          <li key={line}>{line}</li>
        ))}
        {output.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </motion.section>
  );
}

/* One locator row in the shared row look. Hours sit in the meta line and
   coverage in a pill, both as the source gave them ("not confirmed"). */
export function LocatorRow({
  row,
  index,
  selected,
  scrollIntoView,
  unmapped,
  onSelect,
  requestPrefill,
  savedPhase,
}: {
  row: LocatorListing;
  /** What the search knew (brand, ZIP), for the Request service form. */
  requestPrefill?: RequestPrefill;
  savedPhase?: string;
  index: number;
  selected: boolean;
  scrollIntoView: boolean;
  unmapped: boolean;
  onSelect: () => void;
}) {
  const tel = telHref(row.phone);
  const source = safeHref(row.sourceUrl);
  const meta = [row.address === null ? null : plainDashes(row.address), formatMiles(row.miles), row.hours]
    .filter(Boolean)
    .join(" · ");

  return (
    <ResultRow
      rowKey={row.id}
      name={plainDashes(row.name)}
      meta={meta}
      index={index}
      selected={selected}
      scrollIntoView={scrollIntoView}
      unmapped={unmapped}
      onSelect={onSelect}
      pills={
        <>
          <FesPill tone={row.labelKind === "listed_by" ? "green" : "muted"} title={row.sourceName}>
            {row.label}
          </FesPill>
          {row.detail && <FesPill>{plainDashes(row.detail)}</FesPill>}
          <FesPill>{row.coverage}</FesPill>
        </>
      }
      actions={
        <>
          <CallAction phone={row.phone} tel={tel} />
          <RequestServiceButton
            savedPhase={savedPhase}
            companyId={row.id}
            company={{
              name: plainDashes(row.name),
              source: "locator",
              sourceLabel: row.label,
              ...(row.phone ? { phone: row.phone } : {}),
            }}
            {...(requestPrefill ? { prefill: requestPrefill } : {})}
          />
          {source && (
            <a
              href={source}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View source"
              title={`View source: ${row.sourceName}`}
              className={ICON_ACTION}
            >
              <IconExternalLink size={16} />
            </a>
          )}
        </>
      }
    />
  );
}

/** One line per outcome group, so a person can see what was checked, what is off and what failed. */
export function sourceLines(sources: LocatorSourceStatus[]): string[] {
  const checked = sources.filter((s) => s.status === "ok").map((s) => `${s.name} (${s.count})`);
  const off = sources.filter((s) => s.status === "disabled").map((s) => s.name);
  const failed = sources.filter((s) => s.status === "error").map((s) => s.name);
  return [
    checked.length > 0 ? `Checked: ${checked.join(", ")}.` : null,
    off.length > 0 ? `Off pending a terms check: ${off.join(", ")}.` : null,
    failed.length > 0 ? `Couldn't reach: ${failed.join(", ")}.` : null,
  ].filter((line): line is string => line !== null);
}
