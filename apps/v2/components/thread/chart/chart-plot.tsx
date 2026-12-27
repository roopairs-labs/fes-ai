"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Label,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  formatChartTick,
  formatChartValue,
  forX,
  isStacked,
  type ChartSpec,
} from "@/lib/chart-spec";
import { wrapText } from "@/lib/wrap-text";
import { BarNameAxis } from "./bar-name-axis";
import { NAME_LINE } from "./bar-names";
import {
  ANIMATION_MS,
  AXIS_PROPS,
  CATEGORY_KEY,
  GRID_PROPS,
  hbarGutter,
  hbarHeight,
  MARK_GAP,
  PIE_HEIGHT,
  PLOT_HEIGHT,
  toRows,
  toSlices,
  X_AXIS_HEIGHT,
  yDomain,
} from "./chart-data";
import { ChartTooltip } from "./chart-tooltip";
import { textWidth } from "./text-width";

/* Every chart form, on Recharts. Recharts owns the maths — scales, ticks,
   stacking, hit testing, the entrance — and this file owns how it looks:
   hairline solid gridlines, recessive 10px axis labels, thin marks, and the
   2px of card tone that separates touching fills.

   The one thing worth knowing before editing: `data` must keep a stable
   identity across renders. This card sits inside the assistant message,
   which re-renders on every tick of the typewriter while a reply streams,
   and Recharts replays its entrance whenever the data it was handed looks
   new. The spec is frozen upstream (see chart-card.tsx) so the memo below
   actually holds. */

const BAR_RADIUS = 4;
/** The size the axes' own names are written in. */
const LABEL_SIZE = 11;

/** A stack's rounded end belongs to the segment on top and nowhere else;
 *  the ones underneath butt into it and stay square. */
function barRadius(
  isLast: boolean,
  horizontal: boolean,
  stacked: boolean,
): [number, number, number, number] {
  if (stacked && !isLast) return [0, 0, 0, 0];
  return horizontal
    ? [0, BAR_RADIUS, BAR_RADIUS, 0]
    : [BAR_RADIUS, BAR_RADIUS, 0, 0];
}

/** The box a chart is drawn in. A screen reader gets one picture with a name,
 *  because the numbers read better in the card's table than off the axes. */
function PlotBox({
  spec,
  height = PLOT_HEIGHT,
  children,
}: {
  spec: ChartSpec;
  height?: number;
  children: ReactNode;
}) {
  return (
    <div
      role="img"
      aria-label={`${spec.title}. "Show the numbers" has the values.`}
      className="@container mt-3 w-full"
    >
      <ResponsiveContainer width="100%" height={height}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

export function ChartPlot({
  spec,
  colors,
  activeSeries,
  draw,
}: {
  spec: ChartSpec;
  colors: string[];
  /** Series highlighted from the legend — the rest recede. */
  activeSeries: number | null;
  /** Play the entrance. False on a cold mount, so re-opening a thread
   *  paints its charts at rest rather than replaying every one. */
  draw: boolean;
}) {
  const rows = useMemo(() => toRows(spec), [spec]);
  const slices = useMemo(() => toSlices(spec), [spec]);
  const [nameDepth, setNameDepth] = useState(NAME_LINE);
  const stacked = isStacked(spec);

  const margin = {
    top: 8,
    right: 8,
    bottom: spec.xLabel ? 16 : 0,
    left: spec.yLabel ? 8 : 0,
  };

  /* The side axis' name runs along the plot, so that's how long a line of it
     can be. */
  const sideRoom = PLOT_HEIGHT - margin.top - X_AXIS_HEIGHT - margin.bottom;
  const sideLines = useMemo(
    () => wrapText(spec.yLabel ?? "", sideRoom, (text) => textWidth(text, LABEL_SIZE)).length,
    [spec.yLabel, sideRoom],
  );

  const dim = (index: number) =>
    activeSeries !== null && activeSeries !== index ? 0.25 : 1;

  const anim = {
    isAnimationActive: draw,
    animationDuration: ANIMATION_MS,
    animationEasing: "ease-out" as const,
  };

  const tick = useCallback((value: number) => formatChartTick(value, spec), [spec]);
  const tooltip = <ChartTooltip spec={spec} />;

  /* Axis captions ride on the axes themselves so they end up inside the
     SVG, which is what the PNG export copies. */
  const xCaption = spec.xLabel ? (
    <Label value={spec.xLabel} position="insideBottom" offset={-4} fill="var(--color-muted-foreground)" fontSize={LABEL_SIZE} />
  ) : null;
  /* As wide as its numbers and its name need. The name goes in as `label`,
     because the automatic width doesn't count a <Label> inside the axis.

     The memo matters: given new props, Recharts forgets the width it measured
     and starts over. The names under the bars are laid out from that width and
     set the chart's height, so without it the two chase each other forever. */
  const yAxis = useMemo(
    () => ({
      ...AXIS_PROPS,
      width: "auto" as const,
      tickFormatter: tick,
      label: spec.yLabel
        ? {
            value: spec.yLabel,
            angle: -90,
            position: "insideLeft" as const,
            width: sideRoom,
            offset: 5 + ((sideLines - 1) * LABEL_SIZE) / 2,
            fill: "var(--color-muted-foreground)",
            style: { fontSize: LABEL_SIZE, textAnchor: "middle" as const },
          }
        : undefined,
    }),
    [spec.yLabel, tick, sideRoom, sideLines],
  );

  if (spec.type === "pie") {
    const total = formatChartValue(
      slices.reduce((sum, slice) => sum + slice.value, 0),
      spec,
    );
    return (
      <PlotBox spec={spec} height={PIE_HEIGHT}>
        <PieChart accessibilityLayer={false}>
          <Tooltip content={tooltip} />
          <Pie
            data={slices}
            dataKey="value"
            nameKey="name"
            innerRadius={44}
            outerRadius={78}
            paddingAngle={1}
            /* Card tone carves the gaps: negative space, not a border. */
            stroke="var(--well)"
            strokeWidth={MARK_GAP}
            {...anim}
          >
            {slices.map((slice, index) => (
              <Cell
                key={slice.name + index}
                fill={colors[index]}
                fillOpacity={dim(index)}
              />
            ))}
            {/* The hole earns its keep by holding the total. Recharts works
                out the middle: for `center` its viewBox is the plot area's
                box, which has no cx or cy. Real SVG text, so the PNG export
                gets it. */}
            <Label
              position="center"
              content={({ x, y }) => (
                <>
                  <text
                    x={x}
                    y={y}
                    dy={-6}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[11px]"
                  >
                    total
                  </text>
                  <text
                    x={x}
                    y={y}
                    dy={12}
                    textAnchor="middle"
                    className="fill-foreground font-semibold"
                    /* A long total shrinks to stay inside the ring. */
                    style={{ fontSize: Math.min(16, 140 / total.length) }}
                  >
                    {total}
                  </text>
                </>
              )}
            />
          </Pie>
        </PieChart>
      </PlotBox>
    );
  }

  if (spec.type === "scatter") {
    const points = spec.series.map((series) => series.points ?? []);
    return (
      <PlotBox spec={spec}>
        <ScatterChart margin={margin} accessibilityLayer={false}>
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis
            {...AXIS_PROPS}
            type="number"
            dataKey="x"
            tickFormatter={(value: number) => formatChartTick(value, forX(spec))}
          >
            {xCaption}
          </XAxis>
          <YAxis {...yAxis} type="number" dataKey="y" />
          <Tooltip
            content={<ChartTooltip spec={spec} scatter />}
            cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
          />
          {spec.series.map((series, index) => (
            <Scatter
              key={series.name}
              name={series.name}
              data={points[index]}
              fill={colors[index]}
              fillOpacity={dim(index)}
              /* A surface ring, not a border — overlapping dots stay
                 countable without outlining each one. */
              stroke="var(--well)"
              strokeWidth={MARK_GAP}
              {...anim}
            />
          ))}
        </ScatterChart>
      </PlotBox>
    );
  }

  if (spec.type === "hbar") {
    const gutter = hbarGutter(560);
    return (
      <PlotBox spec={spec} height={hbarHeight(spec.categories?.length ?? 0)}>
        <BarChart
          layout="vertical"
          data={rows}
          margin={margin}
          barCategoryGap="22%"
          barGap={MARK_GAP}
          accessibilityLayer={false}
        >
          <CartesianGrid {...GRID_PROPS} horizontal={false} />
          <XAxis
            {...AXIS_PROPS}
            type="number"
            domain={yDomain(spec)}
            tickFormatter={tick}
          >
            {xCaption}
          </XAxis>
          <YAxis
            {...AXIS_PROPS}
            type="category"
            dataKey={CATEGORY_KEY}
            width={gutter}
            tick={{ ...AXIS_PROPS.tick, fontSize: 11 }}
          />
          <Tooltip content={tooltip} cursor={{ fill: "var(--border)" }} />
          {spec.series.map((series, index) => (
            <Bar
              key={series.name}
              dataKey={series.name}
              fill={colors[index]}
              fillOpacity={dim(index)}
              stackId={stacked ? "stack" : undefined}
              stroke={stacked ? "var(--well)" : undefined}
              strokeWidth={stacked ? MARK_GAP : undefined}
              radius={barRadius(
                index === spec.series.length - 1,
                true,
                stacked,
              )}
              {...anim}
            />
          ))}
        </BarChart>
      </PlotBox>
    );
  }

  const axes = (
    <>
      <CartesianGrid {...GRID_PROPS} vertical={false} />
      {spec.type === "bar" ? (
        <BarNameAxis rows={rows} depth={nameDepth} onDepthChange={setNameDepth}>
          {xCaption}
        </BarNameAxis>
      ) : (
        <XAxis {...AXIS_PROPS} dataKey={CATEGORY_KEY} interval="preserveStartEnd">
          {xCaption}
        </XAxis>
      )}
      <YAxis {...yAxis} domain={yDomain(spec)} />
    </>
  );

  if (spec.type === "bar") {
    return (
      <PlotBox spec={spec} height={PLOT_HEIGHT + nameDepth - NAME_LINE}>
        <BarChart
          data={rows}
          margin={margin}
          barCategoryGap="22%"
          barGap={MARK_GAP}
          accessibilityLayer={false}
        >
          {axes}
          <Tooltip content={tooltip} cursor={{ fill: "var(--border)" }} />
          {spec.series.map((series, index) => (
            <Bar
              key={series.name}
              dataKey={series.name}
              fill={colors[index]}
              fillOpacity={dim(index)}
              stackId={stacked ? "stack" : undefined}
              stroke={stacked ? "var(--well)" : undefined}
              strokeWidth={stacked ? MARK_GAP : undefined}
              radius={barRadius(
                index === spec.series.length - 1,
                false,
                stacked,
              )}
              {...anim}
            />
          ))}
        </BarChart>
      </PlotBox>
    );
  }

  if (spec.type === "area") {
    return (
      <PlotBox spec={spec}>
        <AreaChart data={rows} margin={margin} accessibilityLayer={false}>
          {axes}
          <Tooltip
            content={tooltip}
            cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
          />
          {spec.series.map((series, index) => (
            <Area
              key={series.name}
              type="linear"
              dataKey={series.name}
              stackId={stacked ? "stack" : undefined}
              fill={colors[index]}
              /* A stack's bands are solid and separated by card tone; a
                 plain area is a wash under its own line. */
              fillOpacity={(stacked ? 0.9 : 0.14) * dim(index)}
              stroke={stacked ? "var(--well)" : colors[index]}
              strokeWidth={stacked ? MARK_GAP : 2}
              strokeOpacity={dim(index)}
              connectNulls={false}
              {...anim}
            />
          ))}
        </AreaChart>
      </PlotBox>
    );
  }

  return (
    <PlotBox spec={spec}>
      <LineChart data={rows} margin={margin} accessibilityLayer={false}>
        {axes}
        <Tooltip
          content={tooltip}
          cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
        />
        {spec.series.map((series, index) => (
          <Line
            key={series.name}
            type="linear"
            dataKey={series.name}
            stroke={colors[index]}
            strokeOpacity={dim(index)}
            strokeWidth={2}
            dot={false}
            activeDot={{
              r: 3.5,
              stroke: "var(--well)",
              strokeWidth: MARK_GAP,
            }}
            connectNulls={false}
            {...anim}
          />
        ))}
      </LineChart>
    </PlotBox>
  );
}
