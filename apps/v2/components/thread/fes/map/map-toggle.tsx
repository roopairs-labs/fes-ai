"use client";

import { IconMap, IconMapOff } from "@tabler/icons-react";

import { closeArtifactPanel, openMapPanel, useArtifactPanel } from "@/lib/artifact-panel";
import type { FesMapView } from "./map-view";

/* Opens (or closes) the results map for one FES answer. On a phone this is
   the only way in, since the map would cover the chat. */
export function MapToggle({ view, open, label = "Map" }: { view: FesMapView; open: boolean; label?: string }) {
  return (
    <button
      type="button"
      onClick={() => (open ? closeArtifactPanel() : openMapPanel(view))}
      aria-pressed={open}
      className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.05] hover:text-foreground aria-pressed:bg-foreground/[0.06] aria-pressed:text-foreground"
    >
      {open ? <IconMapOff size={14} /> : <IconMap size={14} />}
      {open ? "Hide map" : label}
    </button>
  );
}

/** Whether the side panel is showing this view's map right now. */
export function useMapOpen(viewId: string | undefined): boolean {
  const { target } = useArtifactPanel();
  return target?.kind === "map" && target.view.id === viewId;
}
