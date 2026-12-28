import { formatChartValue, forX, type ChartSpec } from "./chart-spec";

/* A chart as plain text: its title, and the numbers it draws as a table. */

const row = (cells: string[]) => `| ${cells.map((cell) => cell.replace(/\s+/g, " ").replaceAll("|", "\\|")).join(" | ")} |`;

function tableOf(spec: ChartSpec): string[][] {
  if (spec.type === "scatter") {
    return [
      ["", spec.xLabel ?? "x", spec.yLabel ?? "y"],
      ...spec.series.flatMap(({ name, points = [] }) =>
        points.map(({ x, y }) => [name, formatChartValue(x, forX(spec)), formatChartValue(y, spec)]),
      ),
    ];
  }
  return [
    [spec.xLabel ?? "", ...spec.series.map(({ name }) => name)],
    ...(spec.categories ?? []).map((category, index) => [
      category,
      ...spec.series.map(({ values }) => {
        const value = values?.[index];
        return value === null || value === undefined ? "–" : formatChartValue(value, spec);
      }),
    ]),
  ];
}

export function chartMarkdown(spec: ChartSpec): string {
  const [head, ...rows] = tableOf(spec);
  const table = [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");
  return [`**Chart: ${spec.title}**`, spec.subtitle, table, spec.source && `*${spec.source}*`].filter(Boolean).join("\n\n");
}
