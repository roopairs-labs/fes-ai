// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { sanitizeMermaidSvg } from "./mermaid-safety";
import fixtures from "./mermaid-svg-fixtures.json";
import { describeDrawing, flowchartSteps, type Flowchart } from "./mermaid-text";

const withoutTags = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&quot;", '"');

function chart({
  boxes,
  arrows = [],
  groups = [],
}: {
  boxes: Record<string, string>;
  arrows?: ReturnType<Flowchart["getEdges"]>;
  groups?: ReturnType<Flowchart["getSubGraphs"]>;
}): Flowchart {
  return {
    getVertices: () => new Map(Object.entries(boxes).map(([id, text]) => [id, { text }])),
    getEdges: () => arrows,
    getSubGraphs: () => groups,
  };
}

describe("the steps of a flowchart", () => {
  test("each line says where it starts, the answer and where it leads", () => {
    const steps = flowchartSteps(
      chart({
        boxes: { A: "Cooler is warm", B: "Is the fan running?", C: "Call a Service Company", D: "Clean the coil" },
        arrows: [
          { start: "A", end: "B", text: "", type: "arrow_point" },
          { start: "B", end: "C", text: "No", type: "arrow_point" },
          { start: "B", end: "D", text: "Yes", type: "arrow_point" },
        ],
      }),
      withoutTags,
    );
    expect(steps).toEqual([
      "Cooler is warm → Is the fan running?",
      "Is the fan running? (No) → Call a Service Company",
      "Is the fan running? (Yes) → Clean the coil",
    ]);
  });

  test("a line without a head, one with two and one that isn't drawn", () => {
    const steps = flowchartSteps(
      chart({
        boxes: { A: "Fryer", B: "Hood", C: "Panel" },
        arrows: [
          { start: "A", end: "B", text: "", type: "arrow_open", stroke: "normal" },
          { start: "B", end: "C", text: "", type: "double_arrow_point", stroke: "normal" },
          { start: "A", end: "C", text: "", type: "arrow_open", stroke: "invisible" },
        ],
      }),
      withoutTags,
    );
    expect(steps).toEqual(["Fryer – Hood", "Hood ↔ Panel"]);
  });

  test("groups by their title, then the boxes nothing leads to", () => {
    const steps = flowchartSteps(
      chart({
        boxes: { E: "Fryer", F: "Oven", K: "K", G: "Office", N: "Notes" },
        arrows: [{ start: "K", end: "G", text: "calls", type: "arrow_point" }],
        groups: [{ id: "K", title: "Kitchen", nodes: ["E", "F"] }],
      }),
      withoutTags,
    );
    expect(steps).toEqual(["Kitchen (calls) → Office", "Kitchen: Fryer, Oven", "Notes"]);
  });

  test("a label is read as words, not as Mermaid keeps it", () => {
    const steps = flowchartSteps(chart({ boxes: { A: "Call a ﬂ°quot¶ßService<br/>Companyﬂ°quot¶ß" } }), withoutTags);
    expect(steps).toEqual(['Call a "Service Company"']);
  });
});

describe("the drawing", () => {
  const root = (svg: string) => /^<svg[^>]*>/.exec(svg)![0];

  test("is one picture with a name, in place of what Mermaid calls it", () => {
    const named = root(describeDrawing(fixtures.flowchart, []));
    expect(named).toContain('role="img" aria-label="Diagram"');
    expect(named).not.toMatch(/graphics-document|roledescription/);
  });

  test("is a group when it holds a link, so the link can be reached", () => {
    const linked = fixtures.flowchart.replace("</svg>", '<a xlink:href="https://example.com">Manual</a></svg>');
    expect(root(describeDrawing(linked, []))).toContain('role="group" aria-label="Diagram"');
  });

  test("carries its steps through the scrub, whatever is in them", () => {
    const steps = ["Is it < 41 & dry? (No) → Call", "Say \"><script>\" $& → Done"];
    expect(root(sanitizeMermaidSvg(describeDrawing(fixtures.flowchart, steps), []))).toContain(
      'aria-description="Is it &lt; 41 &amp; dry? (No) → Call; Say &quot;&gt;&lt;script&gt;&quot; $&amp; → Done"',
    );
    expect(root(describeDrawing(fixtures.sequence, []))).not.toContain("aria-description");
  });
});
