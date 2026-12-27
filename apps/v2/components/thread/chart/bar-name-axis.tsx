"use client";

import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { usePlotArea, XAxis } from "recharts";

import { layoutBarNames, NAME_LINE, type BarNames } from "./bar-names";
import { AXIS_PROPS, AXIS_TICK, CATEGORY_KEY, X_AXIS_HEIGHT, type ChartRow } from "./chart-data";
import { textWidth } from "./text-width";

const nameWidth = (name: string) => textWidth(name, AXIS_TICK.fontSize);

/** The bottom axis of a bar chart. Bars are told apart by their names alone,
 *  so where a line chart may skip some, this one makes room for them all. */
export function BarNameAxis({
  rows,
  depth,
  onDepthChange,
  children,
}: {
  rows: ChartRow[];
  /** How far the names reach below the bars. The chart holds it, so that the
   *  chart grows in the same step as its axis and the bars keep their height. */
  depth: number;
  onDepthChange: (depth: number) => void;
  /** The axis' caption. */
  children?: ReactNode;
}) {
  const names = useMemo(() => rows.map((row) => String(row[CATEGORY_KEY])), [rows]);
  const plot = usePlotArea();
  const width = plot?.width ?? 0;
  const left = plot?.x ?? 0;
  const layout = useMemo(
    () => (width > 0 ? layoutBarNames(names, { band: width / names.length, left }, nameWidth) : null),
    [names, width, left],
  );
  const needed = Math.ceil(layout?.depth ?? NAME_LINE);
  useLayoutEffect(() => onDepthChange(needed), [needed, onDepthChange]);

  return (
    <XAxis
      {...AXIS_PROPS}
      dataKey={CATEGORY_KEY}
      height={X_AXIS_HEIGHT + depth - NAME_LINE}
      interval={layout ? layout.every - 1 : 0}
      tick={layout ? <BarName names={names} layout={layout} /> : false}
    >
      {children}
    </XAxis>
  );
}

/** One name, hung from the middle of its bar. Recharts fills in where. */
function BarName({
  names,
  layout,
  x = 0,
  y = 0,
  payload,
}: {
  names: string[];
  layout: BarNames;
  x?: number;
  y?: number;
  payload?: { value: string };
}) {
  const lines = layout.lines[names.indexOf(payload?.value ?? "")] ?? [];
  const flat = layout.angle === 0;
  const firstLine = flat ? 7 : 3.5 - ((lines.length - 1) * NAME_LINE) / 2;
  return (
    <text
      {...AXIS_TICK}
      transform={`translate(${x} ${y}) rotate(${layout.angle})`}
      textAnchor={flat ? "middle" : "end"}
    >
      {lines.map((line, index) => (
        <tspan key={index} x={0} y={firstLine + index * NAME_LINE}>
          {line}
        </tspan>
      ))}
    </text>
  );
}
