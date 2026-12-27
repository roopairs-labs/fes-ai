import { convexTest, type TestConvex } from "convex-test";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import schema from "../../../convex/schema";

/* An in-memory backend for bun, plus what the code itself says about its
   public functions and its workspace tables. bun has no import.meta.glob, so
   the file map convex-test needs is read from disk. */

const CONVEX = join(import.meta.dir, "..", "..", "..", "convex");

export type FunctionFiles = Record<string, () => Promise<Record<string, unknown>>>;
export type Backend = TestConvex<typeof schema>;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.[jt]s$/.test(name) && !/\.(test|d|config)\.ts$/.test(name) ? [path] : [];
  });
}

const functionFiles: FunctionFiles = Object.fromEntries(
  sourceFiles(CONVEX).map((path) => [`/convex/${relative(CONVEX, path)}`, () => import(path)]),
);

/** `planted` adds functions that exist only in a test (harness.test.ts). */
export function createBackend(planted: FunctionFiles = {}): Backend {
  return convexTest(schema, { ...functionFiles, ...planted });
}

type Table = keyof typeof schema.tables;
export const TABLES = Object.keys(schema.tables) as Table[];

/** Tables whose every row belongs to one workspace, and workspaces itself. */
export const WORKSPACE_TABLES = TABLES.filter((table) => {
  const { fields } = schema.tables[table].validator as { fields: Record<string, { isOptional: string }> };
  return table === "workspaces" || fields.workspaceId?.isOptional === "required";
});

type PublicFunction = { file: string; name: string; args: string[]; idTables: Table[] };

type Registered = {
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  exportArgs?: () => string;
};

/** Every public query, mutation and action, with its arguments and the tables they name. */
export async function publicFunctions(): Promise<PublicFunction[]> {
  const found: PublicFunction[] = [];
  for (const [path, load] of Object.entries(functionFiles)) {
    if (path.includes("/_generated/")) continue;
    const file = path.replace("/convex/", "").replace(/\.[jt]s$/, "");
    for (const [exported, value] of Object.entries(await load())) {
      const fn = value as Registered | null;
      if (!fn?.isPublic || !(fn.isQuery || fn.isMutation || fn.isAction)) continue;
      const validator = fn.exportArgs?.() ?? "{}";
      found.push({
        file,
        name: `${file}:${exported}`,
        args: Object.keys((JSON.parse(validator) as { value?: object }).value ?? {}),
        idTables: [...validator.matchAll(/"tableName":"(\w+)"/g)].map((match) => match[1] as Table),
      });
    }
  }
  return found;
}
