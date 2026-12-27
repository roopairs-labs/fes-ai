import { describe, expect, test } from "bun:test";

import { FES_TOOLS, isFesToolName, type FesToolName } from "../../convex/fes/schemas";
import { contract, inline, variants, violations, type JsonSchema } from "./contract";

/* The recordings hold one answer per tool (fesTranscripts.test.ts reads
   those). The directory may send anything its contract allows, so chat has to
   read all of it and keep all of it. */

const TOOLS = Object.keys(contract.tools).filter(isFesToolName);

/** Fields the directory sent that chat dropped or changed. */
function lost(sent: unknown, kept: unknown, path = "answer"): string[] {
  if (!sent || typeof sent !== "object") return Object.is(sent, kept) ? [] : [path];
  if (!kept || typeof kept !== "object") return [path];
  return Object.entries(sent).flatMap(([key, value]) =>
    lost(value, (kept as Record<string, unknown>)[key], `${path}.${key}`),
  );
}

/** What chat fails to read or keep from an answer. */
function unread(tool: FesToolName, answer: unknown): string[] {
  const parsed = FES_TOOLS[tool].output.safeParse(answer);
  return parsed.success
    ? lost(answer, parsed.data)
    : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

/** The schema with one value nobody agreed on added to every enum. */
function withNewLabel(schema: JsonSchema): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const copy = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
    return Array.isArray(copy.enum) ? { ...copy, enum: [...copy.enum, "brand_new"] } : copy;
  };
  return walk(inline(schema)) as JsonSchema;
}

describe("chat reads every answer the contract allows", () => {
  test.each(TOOLS.map((tool) => [tool] as const))("%s", (tool) => {
    const { output } = contract.tools[tool];
    const answers = variants(output);
    expect(answers.length).toBeGreaterThan(1);
    for (const answer of answers) {
      expect(violations(output, answer)).toEqual([]);
      expect(unread(tool, answer)).toEqual([]);
    }
  });
});

describe("a label chat has no words for never reaches a card", () => {
  const LABELLED = ["search_companies", "nearby", "find_by_brand", "get_company", "check_coverage", "get_brand"] as const;

  test.each(LABELLED.map((tool) => [tool] as const))("%s", (tool) => {
    const answers = variants(withNewLabel(contract.tools[tool].output)).filter((answer) =>
      JSON.stringify(answer).includes("brand_new"),
    );
    expect(answers.length).toBeGreaterThan(0);
    for (const answer of answers) {
      const parsed = FES_TOOLS[tool].output.safeParse(answer);
      expect(JSON.stringify(parsed.data ?? null)).not.toContain("brand_new");
    }
  });
});
