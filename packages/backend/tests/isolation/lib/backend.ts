import { convexTest, type TestConvex } from "convex-test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import schema from "../../../convex/schema";

/* An in-memory backend for bun, plus what the code itself says about its
   functions and its workspace tables. bun has no import.meta.glob, so the file
   map convex-test needs is read from disk. */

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

const paths = sourceFiles(CONVEX);
const functionFiles: FunctionFiles = Object.fromEntries(
  paths.map((path) => [`/convex/${relative(CONVEX, path)}`, () => import(path)]),
);
/** The files the app wrote, by the name their functions go by. */
const sources = new Map(
  paths.map((path) => [relative(CONVEX, path).replace(/\.[jt]s$/, ""), path] as const).filter(([file]) => !file.startsWith("_generated/")),
);
export const sourceOf = (file: string) => readFileSync(sources.get(file)!, "utf8");

/** `planted` adds functions that exist only in a test (harness.test.ts). */
export function createBackend(planted: FunctionFiles = {}): Backend {
  return convexTest(schema, { ...functionFiles, ...planted });
}

type Table = keyof typeof schema.tables;
export const TABLES = Object.keys(schema.tables) as Table[];

/** Tables whose rows belong to a workspace, and workspaces itself. Chats have no cases yet. */
export const WORKSPACE_TABLES = TABLES.filter((table) => {
  const { fields } = schema.tables[table].validator as { fields: object };
  return table === "workspaces" || ("workspaceId" in fields && table !== "threads");
});

type AppFunction = {
  file: string;
  name: string;
  isPublic: boolean;
  args: string[];
  optional: string[];
  idTables: Table[];
};

type Registered = {
  isPublic?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  exportArgs?: () => string;
};

/** Every query, mutation and action, public or internal, with its arguments and the tables they name. */
export async function appFunctions(): Promise<AppFunction[]> {
  const found: AppFunction[] = [];
  for (const [file, path] of sources) {
    for (const [exported, value] of Object.entries((await import(path)) as Record<string, unknown>)) {
      const fn = value as Registered | null;
      if (!(fn?.isQuery || fn?.isMutation || fn?.isAction)) continue;
      const validator = fn.exportArgs?.() ?? "{}";
      const fields = (JSON.parse(validator) as { value?: Record<string, { optional: boolean }> }).value ?? {};
      found.push({
        file,
        name: `${file}:${exported}`,
        isPublic: fn.isPublic === true,
        args: Object.keys(fields),
        optional: Object.keys(fields).filter((arg) => fields[arg]!.optional),
        idTables: [...validator.matchAll(/"tableName":"(\w+)"/g)].map((match) => match[1] as Table),
      });
    }
  }
  return found;
}

/** Either the start of a top-level declaration, or a lookup in a table and the index it starts from. */
const LOOKUP =
  /^(?:export )?(?:async )?(?:const|function) (\w+)|\.(?:query|normalizeId)\(\s*"(\w+)"(?:\s*\)\s*\.withIndex\(\s*"(\w+)")?/gm;

/** Lookups in workspace tables that do not start from one workspace, as "file:declaration, table". */
export function lookupsAcrossWorkspaces(): string[] {
  return [...sources.keys()].flatMap((file) => {
    let within = "";
    return [...sourceOf(file).matchAll(LOOKUP)].flatMap(([, declared, table, index]) => {
      if (declared) within = declared;
      if (!WORKSPACE_TABLES.includes(table as Table)) return [];
      const indexes = schema.tables[table as Table][" indexes"]();
      const start = indexes.find(({ indexDescriptor }) => indexDescriptor === index)?.fields[0];
      return start === "workspaceId" ? [] : [`${file}:${within}, ${table}`];
    });
  });
}
