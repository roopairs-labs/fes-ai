// Rebrand codemod: rewrites the product name inside string literals,
// template text and JSX text only. Identifiers (WhirlLogo, useWhirlData),
// package names (@whirl/backend), protocol names (whirl:*) and comments are
// left alone. Bun-only (Bun.Glob, Bun.file). Run from apps/v2:
//   bun scripts/rebrand-strings.mjs <from> <to> <dir> [--exclude=glob,glob] [--dry]
import ts from "typescript";
import { Glob } from "bun";

const args = process.argv.slice(2);
const [from, to, dir] = args;
if (!from || !to || !dir) {
  throw new Error("usage: bun scripts/rebrand-strings.mjs <from> <to> <dir> [--exclude=a,b] [--dry]");
}
const dry = args.includes("--dry");
const excludes = (args.find((a) => a.startsWith("--exclude="))?.slice(10) ?? "")
  .split(",")
  .filter(Boolean)
  .map((pattern) => new Glob(pattern));

// The name as a whole word, not part of an identifier or a package path.
const pattern = new RegExp(`(?<![A-Za-z0-9_@/-])${from}(?![A-Za-z0-9_])`, "g");

const STRING_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);

let changedFiles = 0;
let changedHits = 0;
for await (const rel of new Glob("**/*.{ts,tsx}").scan({ cwd: dir })) {
  if (rel.includes("node_modules/") || rel.startsWith(".next/")) continue;
  if (excludes.some((glob) => glob.match(rel))) continue;
  const path = `${dir}/${rel}`;
  const text = await Bun.file(path).text();
  if (!pattern.test(text)) continue;
  pattern.lastIndex = 0;
  const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const spans = [];
  const visit = (node) => {
    if (STRING_KINDS.has(node.kind)) spans.push([node.getStart(source), node.getEnd()]);
    // JSX attribute strings are StringLiterals too, so they're covered above.
    ts.forEachChild(node, visit);
  };
  visit(source);
  let out = "";
  let cursor = 0;
  let hits = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start < cursor) continue;
    out += text.slice(cursor, start);
    out += text.slice(start, end).replace(pattern, () => {
      hits++;
      return to;
    });
    cursor = end;
  }
  out += text.slice(cursor);
  if (hits === 0) continue;
  changedFiles++;
  changedHits += hits;
  console.log(`${hits}\t${rel}`);
  if (!dry) await Bun.write(path, out);
}
console.log(`${dry ? "would change" : "changed"} ${changedHits} in ${changedFiles} files`);
