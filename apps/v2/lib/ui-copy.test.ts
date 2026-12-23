// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/* The product rule (no em dashes) and the FES rebrand cover every string a
   user can read, not only model replies. Comments are free; string literals
   and JSX text are not. Debug fixtures are developer-only. */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = /node_modules|\/debug\/|fixtures|\.test\.|\.next/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (SKIP.test(path) || name.startsWith(".")) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

function visibleStrings(file: string): { line: number; text: string }[] {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string }[] = [];
  const isModulePath = (node: ts.Node) =>
    node.parent !== undefined &&
    (ts.isImportDeclaration(node.parent) ||
    ts.isExportDeclaration(node.parent) ||
    (ts.isCallExpression(node.parent) && node.parent.expression.kind === ts.SyntaxKind.ImportKeyword));
  const visit = (node: ts.Node) => {
    if (isModulePath(node)) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const files = ["components", "app", "lib"].flatMap((dir) => sourceFiles(join(ROOT, dir)));

test("no em dash in any user-visible string", () => {
  const hits = files.flatMap((file) =>
    visibleStrings(file)
      .filter(({ text }) => text.includes("\u2014"))
      .map(({ line, text }) => `${file.slice(ROOT.length + 1)}:${line} ${text.trim().slice(0, 80)}`),
  );
  expect(hits).toEqual([]);
});

test("no leftover template copy in settings and the composer", () => {
  const hits = files
    .filter((file) => /components\/(settings|question-form|chat-view)/.test(file))
    .flatMap((file) =>
      visibleStrings(file)
        .filter(({ text }) => /\bwhirl\b(?![-:])|med student/i.test(text) && !/^["'`]whirl[-:]/i.test(text))
        .map(({ line, text }) => `${file.slice(ROOT.length + 1)}:${line} ${text.trim().slice(0, 80)}`),
    );
  expect(hits).toEqual([]);
});
