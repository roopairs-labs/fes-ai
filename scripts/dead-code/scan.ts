#!/usr/bin/env bun
/**
 * Finds code nothing reaches, across every workspace package at once.
 *
 *   bun scripts/dead-code/scan.ts . [--json out.json] [--area apps/console] [--kind dead,test-only,file-local]
 *
 * Every top-level declaration is a node and every reference is an edge. A node
 * is live when a shipped entry point (roots.ts) reaches it, "test-only" when
 * only tests or scripts reach it, and "dead" when nothing does.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { buildGraph } from "./graph";
import { isProdRoot, isTestFile, isToolFile } from "./roots";

const repo = path.resolve(process.argv[2] ?? ".");
const flag = (name: string) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};

const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "*.ts", "*.tsx", "*.mts", "*.mjs"], { cwd: repo, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && !file.includes("/_generated/") && !file.startsWith("apps/v2/public/"));

const graph = buildGraph(repo, files);

function reach(seeds: string[]) {
  const seen = new Set<string>(seeds);
  const queue = [...seeds];
  while (queue.length) {
    for (const next of graph.edges.get(queue.pop()!) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

const nodes = [...graph.nodes.values()];
const prodSeeds = nodes.filter((node) => isProdRoot(node)).map((node) => node.id);
const testSeeds = nodes.filter((node) => isTestFile(node.file)).map((node) => node.id);
const toolSeeds = nodes.filter((node) => isToolFile(node.file)).map((node) => node.id);
const prod = reach(prodSeeds);
const tool = reach(toolSeeds);
const test = reach(testSeeds);

const rows = nodes
  .filter((node) => !isTestFile(node.file) && !isToolFile(node.file) && node.name !== "<side effects>")
  .map((node) => {
    const refs = graph.refs.get(node.id) ?? [];
    const outside = refs.filter((ref) => ref.file !== node.file);
    const reached = prod.has(node.id) ? "live" : tool.has(node.id) ? "tool-only" : test.has(node.id) ? "test-only" : "dead";
    const callers = refs.filter((ref) => !isTestFile(ref.file));
    const kind =
      node.convex && callers.length === 0
        ? refs.length
          ? "endpoint-tests-only"
          : "endpoint-uncalled"
        : reached === "live" && node.exported && !node.convex && !isProdRoot(node) && outside.length === 0
        ? "file-local"
        : reached === "live" && node.exported && !node.convex && !isProdRoot(node) && outside.every((ref) => isTestFile(ref.file))
          ? "exported-for-tests"
          : reached;
    return { ...node, kind, refs: refs.map((ref) => `${ref.file}:${ref.line}`) };
  });

const area = flag("--area");
const kinds = flag("--kind")?.split(",");
const picked = rows.filter((row) => (!area || row.file.startsWith(area)) && (kinds ? kinds.includes(row.kind) : row.kind !== "live"));
const out = flag("--json");
if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
const counts: Record<string, number> = {};
for (const row of rows) counts[row.kind] = (counts[row.kind] ?? 0) + 1;
console.error(`${files.length} files, ${nodes.length} declarations`, counts);
for (const row of picked.sort((a, b) => a.kind.localeCompare(b.kind) || a.file.localeCompare(b.file) || a.line - b.line)) {
  console.log([row.kind, row.convex ?? "", `${row.file}:${row.line}`, row.name, row.exported ? "export" : "local", `${row.lines} lines`, row.refs.slice(0, 4).join(" ")].join("\t"));
}
