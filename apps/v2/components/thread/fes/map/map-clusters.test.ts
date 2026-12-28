// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  CLUSTER_MAX_ZOOM,
  CLUSTER_RADIUS,
  MAP_MAX_ZOOM,
  clusterClickAction,
  pinFeatures,
  pinsAtAddress,
} from "./map-clusters";
import type { MapPin } from "./map-pins";

/* Checked against MapLibre's own clustering engine, not a made-up zoom: the
   bug this guards was a click rule that only worked for a number the engine
   never answers. The engine is MapLibre's dependency, so it is found there. */
const { Supercluster } = await import(import.meta.resolve("@maplibre/geojson-vt", import.meta.resolve("maplibre-gl")));

type Cluster = { properties: { cluster?: boolean; cluster_id: number; point_count: number } };

function bubblesAt(zoom: number, pins: MapPin[]) {
  const engine = new Supercluster({ radius: CLUSTER_RADIUS, extent: 512, maxZoom: CLUSTER_MAX_ZOOM });
  engine.load(pinFeatures(pins, null).features);
  const shown: Cluster[] = engine.getClusters([-180, -85, 180, 85], zoom);
  return shown
    .filter(({ properties }) => properties.cluster)
    .map(({ properties }) => ({
      count: properties.point_count,
      click: clusterClickAction({
        expansionZoom: engine.getClusterExpansionZoom(properties.cluster_id),
        maxZoom: MAP_MAX_ZOOM,
        currentZoom: zoom,
      }),
    }));
}

const pin = (index: number, lng: number, lat: number): MapPin => ({
  slug: `company-${index}`,
  name: `Company ${index}`,
  index,
  point: { lng, lat },
});

describe("companies at one address", () => {
  const sameAddress = [1, 2, 3].map((index) => pin(index, -122.4194, 37.7749));

  test("a click on their bubble lists them, from far out and from close up", () => {
    expect(bubblesAt(9, sameAddress)).toEqual([{ count: 3, click: "list" }]);
    expect(bubblesAt(MAP_MAX_ZOOM - 1, sameAddress)).toEqual([{ count: 3, click: "list" }]);
  });

  test("they stay one bubble at the deepest zoom instead of a stack of pins", () => {
    expect(bubblesAt(MAP_MAX_ZOOM, sameAddress)).toEqual([{ count: 3, click: "list" }]);
  });

  test("companies a few streets apart still zoom into their own pins", () => {
    const nearby = [pin(1, -122.4194, 37.7749), pin(2, -122.4094, 37.7799)];
    expect(bubblesAt(9, nearby)).toEqual([{ count: 2, click: "zoom" }]);
    expect(bubblesAt(MAP_MAX_ZOOM, nearby)).toEqual([]);
  });

  test("a picked one stands for the others there, and for nobody else", () => {
    const streetsAway = pin(4, -122.4094, 37.7799);
    const pins = [...sameAddress, streetsAway];
    const slugs = (from: MapPin[]) => from.map(({ slug }) => slug);

    expect(slugs(pinsAtAddress(pins, "company-2"))).toEqual(["company-1", "company-2", "company-3"]);
    expect(pinFeatures(pins, "company-2").features.map(({ properties }) => properties.slug)).toEqual(["company-4"]);
    expect(slugs(pinsAtAddress(pins, "company-4"))).toEqual(["company-4"]);
    expect(pinsAtAddress(pins, null)).toEqual([]);
  });
});
