"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import "./company-map.css";

import { useEffect, useRef, useState } from "react";
import {
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import { IconLoader2 } from "@tabler/icons-react";

import {
  createOriginElement,
  createPinElement,
  setPinSelected,
  updatePinElement,
  type MapPin,
} from "./map-pins";
import type { FesMapView } from "./map-view";

/* The MapLibre map behind the FES results panel. Loaded on demand (see
   map-panel.tsx) so the chat page never pays for it. Tiles and styles come
   from OpenFreeMap: free, no key, OpenStreetMap data. */

/* MapLibre looks for its worker next to its own file, which a bundled chunk
   isn't. The worker is one self-contained file, so the bundler ships it as
   a plain asset and MapLibre is told where it went. */
setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href);

const STYLE_URL = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
} as const;

/** Room around the pins so none hide under the controls or the bottom card. */
const FIT_PADDING = { top: 56, right: 56, bottom: 132, left: 48 };
const SINGLE_PIN_ZOOM = 11;
const FIT_MAX_ZOOM = 12;
const REFIT_DELAY_MS = 250;
const CONTINENTAL_US: [number, number] = [-98.5, 39.5];

type MarkerEntry = { marker: Marker; element: HTMLElement };

export function CompanyMap({
  pins,
  origin,
  selected,
  selectedFrom,
  onSelect,
  dark,
}: {
  pins: MapPin[];
  origin: FesMapView["origin"];
  selected: string | null;
  selectedFrom: "list" | "map" | null;
  onSelect: (slug: string) => void;
  dark: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  /* The map, once its style has loaded; everything below waits for it. */
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [failed, setFailed] = useState(() => !canUseWebGL());
  const markersRef = useRef(new Map<string, MarkerEntry>());
  const onSelectRef = useRef(onSelect);
  const styleRef = useRef(dark ? STYLE_URL.dark : STYLE_URL.light);
  const userMovedRef = useRef(false);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  /* Create the map once; tear everything down on unmount. */
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !canUseWebGL()) return;
    let instance: MapLibreMap;
    try {
      instance = new MapLibreMap({
        container,
        style: styleRef.current,
        center: CONTINENTAL_US,
        zoom: 3,
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
      });
    } catch {
      void Promise.resolve().then(() => setFailed(true));
      return;
    }
    instance.touchZoomRotate.disableRotation();
    instance.addControl(new NavigationControl({ showCompass: false }), "top-right");

    let loaded = false;
    const onLoad = () => {
      loaded = true;
      setMap(instance);
    };
    /* Only a failure before the first paint (no style, no WebGL) is fatal;
       a missing tile later just leaves a blank square. */
    const onError = () => {
      if (!loaded) setFailed(true);
    };
    const onUserMove = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) userMovedRef.current = true;
    };
    instance.once("load", onLoad);
    instance.on("error", onError);
    instance.on("movestart", onUserMove);

    /* The panel resizes by drag and by fullscreen, not just with the window. */
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container);

    const markers = markersRef.current;
    return () => {
      observer.disconnect();
      for (const { marker } of markers.values()) marker.remove();
      markers.clear();
      instance.remove();
    };
  }, []);

  /* Follow the app theme. Markers are DOM, so they survive the swap. */
  useEffect(() => {
    const next = dark ? STYLE_URL.dark : STYLE_URL.light;
    if (!map || styleRef.current === next) return;
    styleRef.current = next;
    map.setStyle(next);
  }, [map, dark]);

  /* Keep one marker per pin. */
  useEffect(() => {
    if (!map) return;
    const markers = markersRef.current;
    const wanted = new Set(pins.map((pin) => pin.slug));
    for (const [slug, entry] of markers) {
      if (wanted.has(slug)) continue;
      entry.marker.remove();
      markers.delete(slug);
    }
    for (const pin of pins) {
      const lngLat: [number, number] = [pin.point.lng, pin.point.lat];
      const existing = markers.get(pin.slug);
      if (existing) {
        existing.marker.setLngLat(lngLat);
        updatePinElement(existing.element, pin);
        continue;
      }
      const element = createPinElement(pin);
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        onSelectRef.current(pin.slug);
      });
      const marker = new Marker({ element, anchor: "center" }).setLngLat(lngLat).addTo(map);
      markers.set(pin.slug, { marker, element });
    }
  }, [map, pins]);

  /* The searched place, as a quiet dot under the pins. */
  useEffect(() => {
    if (!map || !origin) return;
    const marker = new Marker({ element: createOriginElement(origin.label), anchor: "center" })
      .setLngLat([origin.lng, origin.lat])
      .addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, origin]);

  /* Frame every pin. Lookups land a few at a time, so this waits a beat and
     stops once the person has moved the map themselves. */
  const frameKey = [
    ...pins.map((pin) => `${pin.slug}@${pin.point.lng},${pin.point.lat}`),
    origin ? `origin@${origin.lng},${origin.lat}` : "",
  ].join("|");
  useEffect(() => {
    if (!map || userMovedRef.current) return;
    const points = [
      ...pins.map((pin) => pin.point),
      ...(origin ? [{ lng: origin.lng, lat: origin.lat }] : []),
    ];
    if (points.length === 0) return;
    const timer = setTimeout(() => {
      const duration = prefersReducedMotion() ? 0 : 600;
      if (points.length === 1) {
        map.easeTo({ center: [points[0].lng, points[0].lat], zoom: SINGLE_PIN_ZOOM, duration });
        return;
      }
      const bounds = new LngLatBounds();
      for (const point of points) bounds.extend([point.lng, point.lat]);
      map.fitBounds(bounds, { padding: fitPadding(map), maxZoom: FIT_MAX_ZOOM, duration });
    }, REFIT_DELAY_MS);
    return () => clearTimeout(timer);
    // frameKey stands in for the pin and origin coordinates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, frameKey]);

  /* Highlight the selected pin; a pick from the list brings it into view. */
  useEffect(() => {
    if (!map) return;
    for (const [slug, { element }] of markersRef.current) {
      setPinSelected(element, slug === selected);
    }
    if (!selected || selectedFrom !== "list") return;
    const pin = pins.find((entry) => entry.slug === selected);
    if (!pin) return;
    userMovedRef.current = true;
    map.easeTo({
      center: [pin.point.lng, pin.point.lat],
      zoom: Math.max(map.getZoom(), 10),
      padding: fitPadding(map),
      duration: prefersReducedMotion() ? 0 : 500,
    });
  }, [map, selected, selectedFrom, pins]);

  return (
    <div className="fes-map absolute inset-0 bg-surface">
      {/* MapLibre makes its container position: relative, so size it outright. */}
      <div ref={containerRef} className="h-full w-full" />
      {!map && !failed && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center bg-surface px-6 text-center text-[13px]/5 text-muted-foreground">
          The map couldn’t load here. Every Service Company is still in the list.
        </div>
      )}
    </div>
  );
}

function fitPadding(map: MapLibreMap) {
  const { clientWidth, clientHeight } = map.getContainer();
  /* A short or narrow panel can't spare the full margins. */
  const scale = Math.min(1, clientWidth / 480, clientHeight / 480);
  return {
    top: Math.round(FIT_PADDING.top * scale),
    right: Math.round(FIT_PADDING.right * scale),
    bottom: Math.round(FIT_PADDING.bottom * scale),
    left: Math.round(FIT_PADDING.left * scale),
  };
}

function canUseWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
