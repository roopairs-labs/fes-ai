/* What a diagram says, for anyone who can't follow its lines.

   To a screen reader Mermaid's SVG is loose words: "Yes", "No", "Clean the
   coil", and nothing on which answer leads where. So the frame
   (mermaid-runtime/frame.ts) names the drawing as one picture and writes a
   flowchart's steps into the SVG's own <desc>, one line each. "Show as text"
   shows the same lines (components/thread/mermaid-diagram.tsx). */

import { escapeText } from "./mermaid-safety";

/** The part of Mermaid's flowchart data the steps are read from. */
export type Flowchart = {
  getVertices(): Map<string, { text?: string }>;
  getEdges(): { start: string; end: string; text: string; type?: string; stroke?: string }[];
  getSubGraphs(): { id: string; title: string; nodes: string[] }[];
};

function arrow(type = ""): string {
  if (type.startsWith("double_")) return "↔";
  return type === "arrow_open" ? "–" : "→";
}

/** One line per arrow, such as "Is the fan running? (No) → Call a Service
 *  Company", then what each group holds and any box nothing leads to.
 *  `plain` gives the words of a label, which Mermaid keeps as HTML. */
export function flowchartSteps(chart: Flowchart, plain: (html: string) => string): string[] {
  // Mermaid codes an entity's & and ; while it parses (its decodeEntities).
  const words = (label: string) =>
    plain(label.replace(/ﬂ°°/g, "&#").replace(/ﬂ°/g, "&").replace(/¶ß/g, ";").replace(/<br\s*\/?>/gi, " "))
      .replace(/\s+/g, " ")
      .trim();

  const names = new Map<string, string>();
  for (const [id, { text }] of chart.getVertices()) names.set(id, words(text || id));
  const groups = chart.getSubGraphs().filter(({ title }) => title.trim());
  for (const { id, title } of groups) names.set(id, words(title));

  const placed = new Set<string>();
  const place = (id: string) => {
    placed.add(id);
    return names.get(id) ?? id;
  };
  const arrows = chart
    .getEdges()
    .filter(({ stroke }) => stroke !== "invisible")
    .map(({ start, end, text, type }) =>
      [place(start), text && `(${words(text)})`, arrow(type), place(end)].filter(Boolean).join(" "),
    );
  const held = groups.map(({ id, nodes }) => `${place(id)}: ${nodes.map(place).join(", ")}`);
  const alone = [...names].filter(([id]) => !placed.has(id)).map(([, name]) => name);
  return [...arrows, ...held, ...alone];
}

/** Mermaid's SVG as one named picture that carries its steps. A drawing with
 *  links is a group, because nothing inside a picture can be reached. */
export function describeDrawing(svg: string, steps: readonly string[]): string {
  const root = /^\s*<svg\b[^>]*>/.exec(svg)?.[0];
  if (!root) return svg;
  const role = /<a[\s>]/.test(svg) ? "group" : "img";
  const named = root
    .replace(/ (?:role|aria-roledescription)="[^"]*"/g, "")
    .replace("<svg", `<svg role="${role}" aria-label="Diagram"`);
  const desc = steps.length ? `<desc class="steps">${escapeText(steps.join("\n"))}</desc>` : "";
  return named + desc + svg.slice(root.length);
}

/** The steps a scrubbed drawing carries: a flowchart's, or none. */
export function stepsIn(svg: string): string[] {
  const text = /<desc class="steps">([^<]*)<\/desc>/.exec(svg)?.[1];
  return text ? text.replace(/&lt;/g, "<").replace(/&amp;/g, "&").split("\n") : [];
}
