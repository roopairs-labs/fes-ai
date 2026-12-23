import type { MapPin } from "./map-pins";
import type { LngLat } from "./map-view";

/* Pin clustering for the results map. MapLibre's GeoJSON source does the
   grouping (cluster: true, no extra service); these pure helpers build its
   data and read back which pins stand alone and which sit in a count bubble,
   so the DOM markers can follow. */

export const PIN_SOURCE_ID = "fes-pins";
export const PIN_LAYER_ID = "fes-pins-tiles";
/** Pixels: pins closer than this on screen share a bubble. */
export const CLUSTER_RADIUS = 44;
/** Past this zoom every pin stands alone. */
export const CLUSTER_MAX_ZOOM = 14;

export type PinFeatureCollection = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: number;
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: { slug: string; index: number };
  }[];
};

/** Every pin except the selected one, which always stands alone so a pick
 *  from the list is never hidden inside a bubble. */
export function pinFeatures(pins: MapPin[], selected: string | null): PinFeatureCollection {
  return {
    type: "FeatureCollection",
    features: pins
      .filter((pin) => pin.slug !== selected)
      .map((pin) => ({
        type: "Feature" as const,
        id: pin.index,
        geometry: { type: "Point" as const, coordinates: [pin.point.lng, pin.point.lat] as [number, number] },
        properties: { slug: pin.slug, index: pin.index },
      })),
  };
}

export type RenderedCluster = { id: number; count: number; point: LngLat };

type SourceFeature = {
  geometry: { type: string; coordinates?: unknown };
  properties: Record<string, unknown> | null;
};

/** Split what the source rendered into standalone pin slugs and clusters.
 *  Tiles repeat features along their edges, so both are deduplicated. */
export function readRendered(
  features: SourceFeature[],
  selected: string | null,
): { slugs: Set<string>; clusters: RenderedCluster[] } {
  const slugs = new Set<string>();
  const clusters = new Map<number, RenderedCluster>();
  if (selected) slugs.add(selected);
  for (const feature of features) {
    const props = feature.properties ?? {};
    if (props.cluster) {
      const id = Number(props.cluster_id);
      const coords = feature.geometry.coordinates;
      if (!Number.isFinite(id) || !Array.isArray(coords) || clusters.has(id)) continue;
      clusters.set(id, {
        id,
        count: Number(props.point_count) || 0,
        point: { lng: Number(coords[0]), lat: Number(coords[1]) },
      });
    } else if (typeof props.slug === "string") {
      slugs.add(props.slug);
    }
  }
  return { slugs, clusters: [...clusters.values()] };
}

export function createClusterElement(count: number): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "fes-map-cluster";
  const dot = document.createElement("span");
  dot.className = "fes-map-cluster-dot";
  element.append(dot);
  updateClusterElement(element, count);
  return element;
}

export function updateClusterElement(element: HTMLElement, count: number): void {
  const label = `${count} Service Companies close together. Zoom in to see them.`;
  element.setAttribute("aria-label", label);
  element.title = label;
  const dot = element.firstElementChild;
  if (dot) dot.textContent = String(count);
}
