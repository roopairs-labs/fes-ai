import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { FES_TOOLS, isFesToolName } from "../convex/fes/schemas";

/* Real /mcp/fes exchanges recorded against fes-app (docs/fes/mcp-transcripts).
   Every tools/call result must parse, and parsing must keep every field the
   server sent: a parser that silently strips a contract field (notes,
   hasMore, a header row) is the drift this test exists to catch. */

const DIR = join(import.meta.dir, "../../../docs/fes/mcp-transcripts");

type Transcript = {
  file: string;
  tool: string;
  result: { structuredContent?: unknown; isError?: boolean };
};

function readTranscripts(): Transcript[] {
  return readdirSync(DIR)
    .filter((file) => /^\d\d-.*\.md$/.test(file))
    .flatMap((file) => {
      const blocks = [...readFileSync(join(DIR, file), "utf8").matchAll(/```json\n([\s\S]*?)\n```/g)];
      const request = JSON.parse(blocks[0][1]);
      if (request.method !== "tools/call") return [];
      const response = JSON.parse(blocks.at(-1)![1]);
      return [{ file, tool: request.params.name, result: response.result }];
    });
}

/** Paths present in `raw` that are missing from `parsed`. */
function droppedPaths(raw: unknown, parsed: unknown, path = "$"): string[] {
  if (Array.isArray(raw)) {
    if (!Array.isArray(parsed)) return [path];
    return raw.flatMap((item, i) => droppedPaths(item, parsed[i], `${path}[${i}]`));
  }
  if (raw && typeof raw === "object") {
    if (!parsed || typeof parsed !== "object") return [path];
    return Object.entries(raw).flatMap(([key, value]) =>
      key in parsed
        ? droppedPaths(value, (parsed as Record<string, unknown>)[key], `${path}.${key}`)
        : [`${path}.${key}`],
    );
  }
  return [];
}

const transcripts = readTranscripts();
const calls = transcripts.filter((t) => !t.result.isError);

describe("recorded /mcp/fes transcripts", () => {
  test("cover all 8 tools", () => {
    expect(new Set(calls.map((t) => t.tool))).toEqual(new Set(Object.keys(FES_TOOLS)));
  });

  for (const { file, tool, result } of calls) {
    test(`${file} parses without dropping fields`, () => {
      if (!isFesToolName(tool)) throw new Error(`Unknown FES tool ${tool}`);
      const parsed = FES_TOOLS[tool].output.parse(result.structuredContent);
      expect(droppedPaths(result.structuredContent, parsed)).toEqual([]);
    });
  }

  test("an unknown slug comes back as a tool error, not structured content", () => {
    const errors = transcripts.filter((t) => t.result.isError);
    expect(errors.length).toBeGreaterThan(0);
    for (const t of errors) expect(t.result.structuredContent).toBeUndefined();
  });
});
