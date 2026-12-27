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
/** The map's deepest zoom. Clustering runs all the way to it, so companies at
 *  one address stay one bubble (which then lists them) instead of coming
 *  apart into a stack where only the top pin can be clicked. */
export const MAP_MAX_ZOOM = 18;
export const CLUSTER_MAX_ZOOM = MAP_MAX_ZOOM;
/** What the engine keeps on a bubble: the list numbers of its companies. */
export const CLUSTER_PROPERTIES = { numbers: ["concat", ["concat", ["get", "index"], " "]] };

export type PinFeatureCollection = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id: number;
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: { slug: string; index: number; name: string };
  }[];
};

/** Everyone at one company's address, itself included: the pins that stay one
 *  bubble even at the deepest zoom. */
export function pinsAtAddress(pins: MapPin[], slug: string | null): MapPin[] {
  const here = pins.find((pin) => pin.slug === slug)?.point;
  if (!here) return [];
  const pixelsPerDegree = (512 * 2 ** MAP_MAX_ZOOM) / 360;
  const northward = pixelsPerDegree / Math.cos((here.lat * Math.PI) / 180);
  return pins.filter(
    ({ point }) =>
      Math.hypot((point.lng - here.lng) * pixelsPerDegree, (point.lat - here.lat) * northward) <= CLUSTER_RADIUS,
  );
}

/** Every pin except the selected one, which always stands alone so a pick
 *  from the list is never hidden inside a bubble. It also stands for everyone
 *  else at its address, who would only be hidden under it. */
export function pinFeatures(pins: MapPin[], selected: string | null): PinFeatureCollection {
  const alone = new Set(pinsAtAddress(pins, selected));
  return {
    type: "FeatureCollection",
    features: pins
      .filter((pin) => !alone.has(pin))
      .map((pin) => ({
        type: "Feature" as const,
        id: pin.index,
        geometry: { type: "Point" as const, coordinates: [pin.point.lng, pin.point.lat] as [number, number] },
        properties: { slug: pin.slug, index: pin.index, name: pin.name },
      })),
  };
}

export type RenderedCluster = {
  id: number;
  count: number;
  point: LngLat;
  /** Its companies' numbers in the list, lowest first. */
  numbers: number[];
};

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
        numbers: (String(props.numbers ?? "").match(/\d+/g) ?? []).map(Number).sort((a, b) => a - b),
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
  element.dataset.count = String(count);
  const label = `${count} Service Companies close together. Select to see them.`;
  element.setAttribute("aria-label", label);
  element.title = label;
  const dot = element.firstElementChild;
  if (dot) dot.textContent = String(count);
}

/** What a bubble click does: zoom to where it splits, or, when it can't split
 *  within the map's zoom range (pins at the same address), list its companies. */
export function clusterClickAction({
  expansionZoom,
  maxZoom,
  currentZoom = 0,
}: {
  expansionZoom: number;
  maxZoom: number;
  currentZoom?: number;
}): "zoom" | "list" {
  if (expansionZoom > maxZoom) return "list";
  if (currentZoom >= maxZoom) return "list";
  return "zoom";
}

