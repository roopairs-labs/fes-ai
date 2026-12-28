"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import "./company-map.css";

import { useEffect, useRef, useState } from "react";
import {
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import { IconLoader2 } from "@tabler/icons-react";

import type { MapSelection } from "@/lib/fes-map-selection";
import { cn } from "@/lib/utils";
import {
  createOriginElement,
  createPinElement,
  setPinSelected,
  updatePinElement,
  type MapPin,
} from "./map-pins";
import {
  CLUSTER_MAX_ZOOM,
  CLUSTER_PROPERTIES,
  CLUSTER_RADIUS,
  MAP_MAX_ZOOM,
  clusterClickAction,
  createClusterElement,
  PIN_LAYER_ID,
  PIN_SOURCE_ID,
  pinFeatures,
  pinsAtAddress,
  readRendered,
  updateClusterElement,
  type PinFeatureCollection,
} from "./map-clusters";
import { createMapCamera } from "./map-camera";
import { markerFor, putInListOrder } from "./map-focus";
import { createStackPopup } from "./map-stack";
import {
  canUseWebGL,
  nextLoadState,
  STYLE_LOAD_DEADLINE_MS,
  type MapLoadEvent,
} from "./map-load";
import type { FesMapView } from "./map-view";

/* The MapLibre map behind the FES results panel. Loaded on demand (see
   map-panel.tsx) so the chat page never pays for it. Tiles and styles come
   from OpenFreeMap: free, no key, OpenStreetMap data. Pins close together
   (a Bay Area search) share a count bubble that zooms in on click; the
   grouping is MapLibre's own GeoJSON cluster option (map-clusters.ts) and
   the pins and bubbles stay DOM markers so they match the chat list. */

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

/** `numbers` are the places in the list it stands for (map-focus.ts). */
type MarkerEntry = { marker: Marker; element: HTMLElement; numbers: number[]; onMap: boolean };
type ClusterEntry = { marker: Marker; element: HTMLElement; numbers: number[] };

export function CompanyMap({
  pins,
  origin,
  selection,
  onSelect,
  dark,
}: {
  pins: MapPin[];
  origin: FesMapView["origin"];
  /** This map's highlighted company, a new object for every pick. */
  selection: MapSelection;
  onSelect: (slug: string) => void;
  dark: boolean;
}) {
  const selected = selection?.slug ?? null;
  const containerRef = useRef<HTMLDivElement>(null);
  /* The map, once its style has loaded; everything below waits for it. */
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const [loadState, setLoadState] = useState(() => (canUseWebGL() ? "loading" : "failed") as ReturnType<typeof nextLoadState>);
  const failed = loadState === "failed";
  /* What the effects below ask of the map once it exists. */
  const closeStackRef = useRef(() => {});
  const refocusRef = useRef<(numbers: number[]) => void>(() => {});
  const onPinRef = useRef<(slug: string) => void>(() => {});
  const pinsRef = useRef(pins);
  const markersRef = useRef(new Map<string, MarkerEntry>());
  const clustersRef = useRef(new Map<number, ClusterEntry>());
  const dataRef = useRef<PinFeatureCollection>(pinFeatures([], null));
  const selectedRef = useRef(selected);
  const onSelectRef = useRef(onSelect);
  const styleRef = useRef<string>(STYLE_URL.light);
  const cameraRef = useRef(createMapCamera());

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  /* Before the framing and pick effects below, which ask the camera. */
  useEffect(() => {
    cameraRef.current.setPick(selection?.from === "list" ? selection.slug : null);
  }, [selection]);

  /* Create the map once; tear everything down on unmount. */
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !canUseWebGL()) return;
    /* The theme as it is right now: `dark` catches up one render after
       mount, and a reopened map would flash the light style first. */
    const darkNow = document.documentElement.classList.contains("dark");
    styleRef.current = darkNow ? STYLE_URL.dark : STYLE_URL.light;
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
      void Promise.resolve().then(() => setLoadState((state) => nextLoadState(state, "no-webgl")));
      return;
    }
    const dispatch = (event: MapLoadEvent) => setLoadState((state) => nextLoadState(state, event));
    instance.touchZoomRotate.disableRotation();
    instance.addControl(new NavigationControl({ showCompass: false }), "top-right");

    /* A theme swap (setStyle) drops sources, so the pin source comes back
       on every style load, with the current pins. */
    const addPinSource = () => {
      if (instance.getSource(PIN_SOURCE_ID)) return;
      instance.addSource(PIN_SOURCE_ID, {
        type: "geojson",
        data: dataRef.current,
        cluster: true,
        clusterRadius: CLUSTER_RADIUS,
        clusterMaxZoom: CLUSTER_MAX_ZOOM,
        clusterProperties: CLUSTER_PROPERTIES,
        /* MapLibre wants a source to go one level past its clusters. */
        maxzoom: CLUSTER_MAX_ZOOM + 1,
      });
      /* Invisible: it only makes MapLibre build the clustered tiles that
         the DOM markers are read from. */
      instance.addLayer({
        id: PIN_LAYER_ID,
        type: "circle",
        source: PIN_SOURCE_ID,
        paint: { "circle-radius": 0, "circle-opacity": 0 },
      });
    };
    instance.setMaxZoom(MAP_MAX_ZOOM);

    /* The companies whose pin or bubble left the map with the focus on it.
       Whatever stands for them once the map is still gets the focus back. */
    let lostFocus: number[] | null = null;
    const refocus = (numbers: number[]) => {
      lostFocus = numbers;
      instance.triggerRepaint();
    };

    /* A bubble that can't split within the zoom range (same address) opens
       a small list of its companies instead. */
    const stack = createStackPopup(instance, {
      onPick: (slug) => onSelectRef.current(slug),
      onLostFocus: refocus,
    });
    const openClusterList = async (clusterId: number, lngLat: [number, number], count: number) => {
      const source = instance.getSource<GeoJSONSource>(PIN_SOURCE_ID);
      if (!source) return;
      const leaves = await source.getClusterLeaves(clusterId, count, 0).catch(() => []);
      const items = leaves.flatMap((leaf) => {
        const props = leaf.properties ?? {};
        return typeof props.slug === "string"
          ? [{ slug: props.slug, index: Number(props.index) || 0, name: String(props.name ?? props.slug) }]
          : [];
      });
      if (items.length > 0) stack.open(items, lngLat, null);
    };
    const onClusterClick = async (clusterId: number, lngLat: [number, number], count: number) => {
      cameraRef.current.moved();
      stack.close();
      const source = instance.getSource<GeoJSONSource>(PIN_SOURCE_ID);
      if (!source) return;
      const expansionZoom = await source.getClusterExpansionZoom(clusterId).catch(() => instance.getZoom() + 2);
      const action = clusterClickAction({
        expansionZoom,
        maxZoom: instance.getMaxZoom(),
        currentZoom: instance.getZoom(),
      });
      if (action === "list") {
        await openClusterList(clusterId, lngLat, count);
        return;
      }
      instance.easeTo({ center: lngLat, zoom: expansionZoom, duration: prefersReducedMotion() ? 0 : 500 });
    };
    closeStackRef.current = stack.close;
    refocusRef.current = refocus;
    /* The picked pin covers everyone else at its address, so it lists them. */
    onPinRef.current = (slug) => {
      const here = slug === selectedRef.current ? pinsAtAddress(pinsRef.current, slug) : [];
      const at = markersRef.current.get(slug)?.marker.getLngLat();
      if (here.length > 1 && at) stack.open(here, at, slug);
      else onSelectRef.current(slug);
    };
    instance.on("style.load", addPinSource);

    /* After every frame, show each pin or bubble the source says stands
       alone at this zoom, and hide the rest. */
    const syncMarkers = () => {
      if (!instance.getSource(PIN_SOURCE_ID) || !instance.isSourceLoaded(PIN_SOURCE_ID)) return;
      const { slugs, clusters } = readRendered(
        instance.querySourceFeatures(PIN_SOURCE_ID),
        selectedRef.current,
      );
      const focused = document.activeElement;
      for (const [slug, entry] of markersRef.current) {
        const show = slugs.has(slug);
        if (show === entry.onMap) continue;
        if (entry.element === focused) lostFocus = entry.numbers;
        if (show) entry.marker.addTo(instance);
        else entry.marker.remove();
        entry.onMap = show;
      }
      const bubbles = clustersRef.current;
      const live = new Set(clusters.map((cluster) => cluster.id));
      for (const [id, entry] of bubbles) {
        if (live.has(id)) continue;
        if (entry.element === focused) lostFocus = entry.numbers;
        entry.marker.remove();
        bubbles.delete(id);
      }
      for (const cluster of clusters) {
        const lngLat: [number, number] = [cluster.point.lng, cluster.point.lat];
        const existing = bubbles.get(cluster.id);
        if (existing) {
          existing.marker.setLngLat(lngLat);
          existing.numbers = cluster.numbers;
          updateClusterElement(existing.element, cluster.count);
          continue;
        }
        const element = createClusterElement(cluster.count);
        element.addEventListener("click", (event) => {
          event.stopPropagation();
          const entry = [...bubbles.entries()].find(([, value]) => value.element === element);
          const id = entry?.[0] ?? cluster.id;
          const at = entry ? (entry[1].marker.getLngLat().toArray() as [number, number]) : lngLat;
          const count = Number(element.dataset.count) || cluster.count;
          void onClusterClick(id, at, count);
        });
        const marker = new Marker({ element, anchor: "center" }).setLngLat(lngLat).addTo(instance);
        bubbles.set(cluster.id, { marker, element, numbers: cluster.numbers });
      }

      const pinsOnMap = [...markersRef.current.values()].filter((entry) => entry.onMap);
      const onMap = [...pinsOnMap, ...bubbles.values()];
      putInListOrder(onMap);
      if (!lostFocus || instance.isMoving()) return;
      if (document.activeElement === document.body) markerFor(onMap, lostFocus)?.focus({ preventScroll: true });
      if (document.activeElement !== document.body) lostFocus = null;
    };
    instance.on("render", syncMarkers);

    /* Moving the map only counts once it is showing: a touch on the empty
       map while it loads must not cost a picked row its trip. The wheel is
       asked about separately because MapLibre leaves the person's event off
       the move that a first wheel notch starts. */
    const onUserMove = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) cameraRef.current.moved();
    };
    const onLoad = () => {
      clearTimeout(deadline);
      instance.on("movestart", onUserMove);
      instance.on("wheel", onUserMove);
      dispatch("load");
      setMap(instance);
    };
    /* Before the style arrives, the only thing that can fail is the style,
       and MapLibre asks for it once. After that an error (a tile, a glyph)
       is never fatal by itself: a map that loads anyway is shown. */
    let styled = false;
    const onStyle = () => {
      styled = true;
    };
    const onError = () => dispatch(styled ? "error" : "no-style");
    const deadline = setTimeout(() => dispatch("deadline"), STYLE_LOAD_DEADLINE_MS);
    instance.once("style.load", onStyle);
    instance.once("load", onLoad);
    instance.on("error", onError);

    /* The panel resizes by drag and by fullscreen, not just with the window. */
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(container);

    const markers = markersRef.current;
    const bubbles = clustersRef.current;
    return () => {
      clearTimeout(deadline);
      stack.close();
      refocusRef.current = () => {};
      observer.disconnect();
      for (const { marker } of markers.values()) marker.remove();
      for (const { marker } of bubbles.values()) marker.remove();
      markers.clear();
      bubbles.clear();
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

  /* Keep one marker per pin; the render loop decides which are on the map. */
  useEffect(() => {
    pinsRef.current = pins;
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
        continue;
      }
      const element = createPinElement(pin);
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        onPinRef.current(pin.slug);
      });
      const marker = new Marker({ element, anchor: "center" }).setLngLat(lngLat);
      markers.set(pin.slug, { marker, element, numbers: [pin.index], onMap: false });
    }
  }, [map, pins]);

  /* Feed the clustered source. The selected pin is left out so it always
     stands alone. */
  useEffect(() => {
    selectedRef.current = selected;
    dataRef.current = pinFeatures(pins, selected);
    if (!map) return;
    const source = map.getSource<GeoJSONSource>(PIN_SOURCE_ID);
    source?.setData(dataRef.current);
    map.triggerRepaint();
  }, [map, pins, selected]);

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
    if (!map || !cameraRef.current.framesAll(pins)) return;
    const points = [
      ...pins.map((pin) => pin.point),
      ...(origin ? [{ lng: origin.lng, lat: origin.lat }] : []),
    ];
    if (points.length === 0) return;
    const timer = setTimeout(() => {
      /* A row picked (or the map moved) while this waited wins. */
      if (!cameraRef.current.framesAll(pins)) return;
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

  /* A pick closes the list it was made from, and any other that is open. */
  useEffect(() => {
    if (selection) closeStackRef.current();
  }, [selection]);

  /* Closing the card of a picked company gives the focus back to its pin. */
  useEffect(() => {
    const markers = markersRef.current;
    if (!selected) return;
    return () => {
      const numbers = markers.get(selected)?.numbers;
      if (numbers && document.activeElement === document.body) refocusRef.current(numbers);
    };
  }, [selected]);

  /* Highlight the selected pin; a pick from the list brings it into view. */
  useEffect(() => {
    if (!map) return;
    const here = pinsAtAddress(pins, selected).map(({ index }) => index);
    for (const pin of pins) {
      const entry = markersRef.current.get(pin.slug);
      if (!entry) continue;
      const isSelected = pin.slug === selected;
      entry.numbers = isSelected ? here : [pin.index];
      updatePinElement(entry.element, pin, isSelected ? here.length - 1 : 0);
      setPinSelected(entry.element, isSelected);
    }
    const pin = cameraRef.current.takePick(pins);
    if (!pin) return;
    map.easeTo({
      center: [pin.point.lng, pin.point.lat],
      zoom: Math.max(map.getZoom(), 10),
      padding: fitPadding(map),
      duration: prefersReducedMotion() ? 0 : 500,
    });
  }, [map, selected, selection, pins]);

  return (
    <div className="fes-map absolute inset-0 bg-surface">
      {/* MapLibre makes its container position: relative, so size it outright.
          It also adds its own classes there, which React would drop if ours
          changed, so hiding a failed map is the wrapper's job. */}
      <div className={cn("h-full w-full", failed && !map && "invisible")}>
        <div ref={containerRef} className="h-full w-full" />
      </div>
      {!map && loadState === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
        </div>
      )}
      {failed && !map && (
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

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
