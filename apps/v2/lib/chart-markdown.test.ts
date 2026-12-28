// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { chartMarkdown } from "./chart-markdown";
import { buildThreadTranscript, type SharedThreadPayload } from "./thread-transcript";

test("a chart is written as a table, with a dash where there is no number", () => {
  expect(
    chartMarkdown({
      type: "bar",
      title: "Repair budget",
      subtitle: "June, US dollars",
      categories: ["Store 12 | North", "Store 14"],
      series: [{ name: "Spent", values: [1200, 850] }, { name: "Left", values: [300, null] }],
      format: "currency",
      currency: "USD",
      source: "From the invoices you uploaded.",
    }),
  ).toBe(
    [
      "**Chart: Repair budget**",
      "June, US dollars",
      "|  | Spent | Left |\n| --- | --- | --- |\n| Store 12 \\| North | $1,200 | $300 |\n| Store 14 | $850 | – |",
      "*From the invoices you uploaded.*",
    ].join("\n\n"),
  );
});

test("a scatter chart is written point by point", () => {
  expect(
    chartMarkdown({
      type: "scatter",
      title: "Age and cost",
      xLabel: "Age in years",
      yLabel: "Cost",
      series: [{ name: "Fryers", points: [{ x: 4, y: 300 }] }, { name: "Ovens", points: [{ x: 9, y: 1250 }] }],
      format: "currency",
      currency: "USD",
    }),
  ).toBe("**Chart: Age and cost**\n\n|  | Age in years | Cost |\n| --- | --- | --- |\n| Fryers | 4 | $300 |\n| Ovens | 9 | $1,250 |");
});

test("the plain text of a shared chat has each chart where it was in the reply", () => {
  const thread: SharedThreadPayload = {
    title: "Budgets",
    messages: [
      {
        id: "1",
        role: "assistant",
        content: "Store 14 has none left. Call before you book.",
        createdAt: 1,
        artifacts: [],
        images: [],
        charts: [
          {
            chart: { type: "bar", title: "Repair budget", categories: ["Store 14"], series: [{ name: "Left", values: [0] }] },
            contentOffset: 23,
          },
        ],
      },
    ],
    documents: {},
    visualizations: {},
  };

  expect(buildThreadTranscript(thread)).toBe(
    [
      "# Budgets",
      "## FES AI",
      "Store 14 has none left.",
      "**Chart: Repair budget**",
      "|  | Left |\n| --- | --- |\n| Store 14 | 0 |",
      "Call before you book.\n",
    ].join("\n\n"),
  );
});
