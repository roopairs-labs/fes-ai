import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/* Convex runs a file's imports again for every call to a function in it. The
   files below hold the small reads and writes that run dozens of times in one
   reply, so one import of the AI toolkit or the billing client in any of them
   makes every answer slower. If this fails, import the light half of a module
   (inference/modelTiers.ts and not inference/billing.ts), or put the function
   that needs the heavy one in a file of its own (replyJobs.ts). */

const CONVEX = join(import.meta.dir, "../convex");
const LIGHT_FILES = [
  "agentApprovals.ts",
  "agents.ts",
  "fes/phases.ts",
  "freeTier/usage.ts",
  "inference.ts",
  "membership/turnAccess.ts",
  "messageQueue.ts",
  "messages.ts",
  "models.ts",
  "threads.ts",
  "turns.ts",
];
const LIGHT_PACKAGES = ["convex", "@convex-dev/persistent-text-streaming"];

const typescript = new Bun.Transpiler({ loader: "ts" });

function fileFor(from: string, path: string): string {
  const base = join(dirname(from), path);
  const file = [base, `${base}.ts`, `${base}.js`, `${base}/index.ts`].find((name) => /\.[jt]s$/.test(name) && existsSync(name));
  if (!file) throw new Error(`${relative(CONVEX, from)} imports ${path}, which isn't there.`);
  return file;
}

/** The way to every other package a file loads. Types and imports made on demand load nothing. */
function heavyImports(entry: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const visit = (file: string, way: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const here = [...way, relative(CONVEX, file)];
    for (const { kind, path } of typescript.scanImports(readFileSync(file, "utf8"))) {
      if (kind !== "import-statement") continue;
      if (path.startsWith(".")) visit(fileFor(file, path), here);
      else if (!LIGHT_PACKAGES.some((name) => path === name || path.startsWith(`${name}/`))) found.push([...here, path].join(" -> "));
    }
  };
  visit(join(CONVEX, entry), []);
  return found;
}

test.each(LIGHT_FILES)("%s loads no heavy package", (file) => {
  expect(heavyImports(file)).toEqual([]);
});

test("the check sees a heavy package through other files", () => {
  expect(heavyImports("replyJobs.ts").some((way) => way.endsWith(" -> ai"))).toBe(true);
});
