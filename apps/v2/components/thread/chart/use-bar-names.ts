"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { plotTextRuler } from "@/lib/chart-export";
import { formatChartTick, isStacked, type ChartSpec } from "@/lib/chart-spec";
import { layoutBarNames, type BarNames } from "./bar-names";
import { AXIS_TICK, plotMargin } from "./chart-data";

/** The gap Recharts leaves between a side axis' numbers and the plot. */
const TICK_GAP = 8;
/** What the side axis' own name takes. */
const SIDE_NAME = 18;
/** The axis ends on a round number, which can be wider than any in the data. */
const ROUNDING = 12;

/** About how wide the side axis will be. Recharts measures it once it draws,
 *  and by then the chart's height has to be settled. */
function sideAxisWidth(spec: ChartSpec, widthOf: (text: string) => number): number {
  const totals = (spec.categories ?? []).map((_, index) =>
    spec.series.reduce((sum, series) => sum + Math.max(series.values?.[index] ?? 0, 0), 0),
  );
  const values = spec.series.flatMap((series) => series.values ?? []).map((value) => value ?? 0);
  const high = Math.max(0, ...(isStacked(spec) ? totals : values));
  const low = Math.min(0, ...values);
  const numbers = [low, high, (high - low) / 4].map((value) => widthOf(formatChartTick(value, spec)));
  return Math.max(...numbers) + TICK_GAP + (spec.yLabel ? SIDE_NAME : 0);
}

/** Where a bar chart's names go in the box it is drawn in, worked out before
 *  Recharts has loaded so the placeholder is as tall as the chart. Null for
 *  every other chart. */
export function useBarNames(spec: ChartSpec) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const isBar = spec.type === "bar";

  useLayoutEffect(() => {
    const node = box.current;
    if (!node || !isBar) return;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, [isBar]);

  const names = useMemo((): BarNames | null => {
    const categories = spec.categories ?? [];
    if (!isBar || width === 0 || categories.length === 0) return null;
    const widthOf = plotTextRuler(AXIS_TICK.fontSize);
    const margin = plotMargin(spec);
    const left = margin.left + sideAxisWidth(spec, widthOf);
    const band = (width - left - ROUNDING - margin.right) / categories.length;
    return layoutBarNames(categories, { band, left }, widthOf);
  }, [spec, isBar, width]);

  return { box, names };
}
