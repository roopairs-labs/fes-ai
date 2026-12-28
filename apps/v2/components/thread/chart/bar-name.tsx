"use client";

import { leaningDrop, NAME_LINE, namedEvery, type BarNames } from "./bar-names";
import { AXIS_TICK } from "./chart-data";

/** One name, hung from the middle of its bar. Recharts fills in where. */
export function BarName({
  names,
  layout,
  x = 0,
  y = 0,
  payload,
  index = 0,
  width = 0,
  visibleTicksCount = 1,
}: {
  names: string[];
  layout: BarNames;
  x?: number;
  y?: number;
  payload?: { value: string };
  index?: number;
  /** The whole axis, which every bar has an equal share of. */
  width?: number;
  visibleTicksCount?: number;
}) {
  if (index % namedEvery(width / visibleTicksCount) !== 0) return null;
  const lines = layout.lines[names.indexOf(payload?.value ?? "")] ?? [];
  const flat = layout.angle === 0;
  /* The middle of a line's letters is 3.5 above the line they stand on. */
  const firstLine = flat ? 7 : 3.5 - ((lines.length - 1) * NAME_LINE) / 2;
  const top = layout.angle === -45 ? y + leaningDrop(lines.length) : y;
  return (
    <text
      {...AXIS_TICK}
      transform={`translate(${x} ${top}) rotate(${layout.angle})`}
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
