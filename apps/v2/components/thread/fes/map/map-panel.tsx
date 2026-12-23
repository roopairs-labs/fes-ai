"use client";

import { useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import { IconLoader2, IconMapPinOff, IconMapPins } from "@tabler/icons-react";

import { CloseButton, FullscreenToggle } from "@/components/thread/artifacts/artifact-shell";
import { closeArtifactPanel } from "@/lib/artifact-panel";
import { selectedSlugFor, selectMapCompany, useMapSelection } from "@/lib/fes-map-selection";
import { useIsDark } from "@/lib/theme";
import type { MapPin } from "./map-pins";
import { countLabel, type FesMapView } from "./map-view";
import { SelectedCompanyCard } from "./selected-company-card";
import { LocateCompanies } from "./locate-companies";
import { useCompanyPoints } from "./use-company-points";

/* MapLibre is a big download, so it loads only when a map actually opens;
   the chat page never carries it. */
const CompanyMap = dynamic(() => import("./company-map").then((module) => module.CompanyMap), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-surface">
      <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
    </div>
  ),
});

/* The side panel for one FES search: a pin for every Service Company with
   a known location, the highlighted one in a card at the bottom, and the
   ones without a location named underneath instead of quietly missing. */
export function MapPanelBody({ view, fullscreen }: { view: FesMapView; fullscreen: boolean }) {
  const points = useCompanyPoints(view);
  const selection = useMapSelection();
  const selected = selectedSlugFor(selection, view.id);
  const dark = useIsDark();

  const pins = useMemo<MapPin[]>(
    () =>
      view.companies.flatMap((company, i) => {
        const point = points.get(company.slug);
        return point ? [{ slug: company.slug, name: company.name, index: i + 1, point }] : [];
      }),
    [view, points],
  );
  const unmapped = view.companies.filter((company) => points.get(company.slug) === null);
  const finding = view.companies.some((company) => points.get(company.slug) === undefined);
  const selectedIndex = view.companies.findIndex((company) => company.slug === selected);
  const selectedCompany = selectedIndex >= 0 ? view.companies[selectedIndex] : null;

  const onSelect = useCallback(
    (slug: string) => selectMapCompany({ viewId: view.id, slug, from: "map" }),
    [view.id],
  );

  const status = finding
    ? "Finding locations…"
    : `${countLabel(view.companies)} · ${pins.length} on the map`;

  return (
    <>
      <LocateCompanies view={view} />
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-black/[0.04] text-muted-foreground dark:bg-white/[0.06]">
          <IconMapPins size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px]/4 font-medium" title={view.heading}>
            {view.heading}
          </span>
          <span className="mt-0.5 truncate text-[11px]/3 text-muted-foreground" aria-live="polite">
            {status}
          </span>
        </span>
        <FullscreenToggle fullscreen={fullscreen} />
        <CloseButton onClose={closeArtifactPanel} label="Close map" />
      </header>

      <div className="relative min-h-0 flex-1">
        <CompanyMap
          pins={pins}
          origin={view.origin}
          selected={selected}
          selectedFrom={selection?.viewId === view.id ? selection.from : null}
          onSelect={onSelect}
          dark={dark}
        />
        {selectedCompany && (
          <SelectedCompanyCard
            key={selectedCompany.slug}
            company={selectedCompany}
            index={selectedIndex + 1}
            mapped={points.get(selectedCompany.slug) !== null}
            view={view}
            onDismiss={() => selectMapCompany(null)}
          />
        )}
      </div>

      {unmapped.length > 0 && (
        <footer className="flex shrink-0 items-start gap-2 border-t border-border px-4 py-2.5 text-[12px]/4 text-muted-foreground">
          <IconMapPinOff size={14} className="mt-px shrink-0" />
          <span className="min-w-0">
            Location not mapped:{" "}
            {unmapped.map((company, i) => (
              <span key={company.slug}>
                {i > 0 && ", "}
                <button
                  type="button"
                  className="underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => selectMapCompany({ viewId: view.id, slug: company.slug, from: "map" })}
                >
                  {company.name}
                </button>
              </span>
            ))}
          </span>
        </footer>
      )}
    </>
  );
}
