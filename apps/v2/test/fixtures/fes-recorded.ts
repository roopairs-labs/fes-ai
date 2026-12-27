import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FES_TOOLS, type FesResult, type FesToolName } from "@whirl/backend/convex/fes/schemas";

/* What fes.directory really answered (docs/fes/mcp-transcripts), parsed the
   way the client parses it. The fixtures in fes.ts are written by hand and
   tidier than the directory: real answers carry source ids, coverage states
   and phone numbers typed however the source typed them. */

const TRANSCRIPTS = fileURLToPath(new URL("../../../../docs/fes/mcp-transcripts/", import.meta.url));

export function recordedFes<T extends FesToolName>(tool: T): Extract<FesResult, { tool: T }> {
  const file = readdirSync(TRANSCRIPTS).find((name) => name.endsWith(`-${tool}.md`));
  if (!file) throw new Error(`no transcript for ${tool}`);
  const blocks = [...readFileSync(TRANSCRIPTS + file, "utf8").matchAll(/```json\n([\s\S]*?)\n```/g)];
  const request = JSON.parse(blocks[0][1]);
  const response = JSON.parse(blocks[blocks.length - 1][1]);
  return {
    tool,
    input: request.params.arguments,
    output: FES_TOOLS[tool].output.parse(response.result.structuredContent),
  } as Extract<FesResult, { tool: T }>;
}
