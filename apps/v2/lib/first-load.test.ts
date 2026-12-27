// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
// @ts-expect-error Same: Bun's own module.
import { Transpiler } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/* Home waits for every module it imports statically, however deep. One such
   import of a package below puts it back in front of every visit, and nothing
   else would fail. Reach these through import() instead: onDemand
   (lib/on-demand.ts) or next/dynamic. Billing needs no library at all:
   lib/billing.tsx calls our own functions. */
const LOADED_LATER = [
  // A chat's messages: markdown, highlighted code, math.
  "streamdown",
  "@streamdown/code",
  "@streamdown/math",
  "katex",
  // Word export.
  "html-docx-js-typescript",
  // The document editors.
  "@tiptap/react",
  "tiptap-markdown",
  // Maps, charts, and the compiler for one-off apps.
  "maplibre-gl",
  "recharts",
  "sucrase",
  // Analytics and billing.
  "posthog-js",
  "autumn-js",
];

const APP = fileURLToPath(new URL("..", import.meta.url));
const HOME = [
  "instrumentation-client.ts",
  "app/layout.tsx",
  "app/error.tsx",
  "app/global-error.tsx",
  "app/(shell)/layout.tsx",
  "app/(shell)/page.tsx",
];
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** Who first imports each file and package home reaches statically. */
function staticImports(): Map<string, string | null> {
  const transpiler = new Transpiler({ loader: "tsx" });
  const importer = new Map<string, string | null>(HOME.map((file) => [file, null]));
  for (const file of importer.keys()) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = readFileSync(join(APP, file), "utf8");
    for (const { path, kind } of transpiler.scan(source).imports) {
      if (kind === "dynamic-import" || path.endsWith(".css")) continue;
      const found = resolve(path, file);
      if (!importer.has(found)) importer.set(found, file);
    }
  }
  return importer;
}

/** A file of this app as its path in it, anything else as its package name. */
function resolve(path: string, from: string): string {
  if (!/^(@\/|\.)/.test(path)) {
    return path.split("/", path.startsWith("@") ? 2 : 1).join("/");
  }
  const base = path.startsWith("@/") ? join(APP, path.slice(2)) : join(APP, dirname(from), path);
  const extension = EXTENSIONS.find((end) => /\.\w+$/.test(base + end) && existsSync(base + end));
  if (extension === undefined) throw new Error(`${from} imports ${path}, which this test cannot find.`);
  return relative(APP, base + extension);
}

const importer = staticImports();

function chainTo(name: string): string[] {
  const chain: string[] = [];
  for (let at: string | null | undefined = importer.has(name) ? name : null; at; at = importer.get(at)) chain.unshift(at);
  return chain;
}

test("the walk follows home down to its packages", () => {
  expect(chainTo("convex").length).toBeGreaterThan(1);
  expect(importer.has("components/thread/thread-view.tsx")).toBe(true);
});

test.each(LOADED_LATER)("home does not wait for %s", (name: string) => {
  expect(chainTo(name)).toEqual([]);
});
