import { convexTest, type TestConvex } from "convex-test";
import type { GenericDataModel, GenericMutationCtx, HttpRouter } from "convex/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import schema from "../../../convex/schema";

/* An in-memory backend for bun, plus what the code itself says about its
   functions and its workspace tables. bun has no import.meta.glob, so the file
   maps convex-test needs are read from disk. */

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

const filesIn = (dir: string, root: string): FunctionFiles =>
  Object.fromEntries(sourceFiles(dir).map((path) => [`/${root}/${relative(dir, path)}`, () => import(path)]));

const functionFiles = filesIn(CONVEX, "convex");
const paths = sourceFiles(CONVEX);
/** The files the app wrote, by the name their functions go by. */
const sources = new Map(
  paths.map((path) => [relative(CONVEX, path).replace(/\.[jt]s$/, ""), path] as const).filter(([file]) => !file.startsWith("_generated/")),
);
export const sourceOf = (file: string) => readFileSync(sources.get(file)!, "utf8");

// The component that holds a reply's text while it is being written. Its own test helper needs Vite.
const STREAMING = "persistentTextStreaming";
const streamingDir = join(dirname(Bun.resolveSync("@convex-dev/persistent-text-streaming/test", import.meta.dir)), "component");
const streamingFiles = filesIn(streamingDir, "component");
const { default: streamingSchema } = await import(join(streamingDir, "schema.ts"));

/** `planted` adds functions that exist only in a test (harness.test.ts). */
export function createBackend(planted: FunctionFiles = {}): Backend {
  const t = convexTest(schema, { ...functionFiles, ...planted });
  t.registerComponent(STREAMING, streamingSchema, streamingFiles);
  return t;
}

/** Runs the jobs that are due, and the ones they start. convex-test's own version also waits a while for later ones. */
export async function runDueJobs(t: Backend) {
  const areDue = () =>
    t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      return jobs.some(({ state, scheduledTime }) => state.kind === "pending" && scheduledTime < Date.now() + 1000);
    });
  while (await areDue()) {
    await Bun.sleep(0);
    await t.finishInProgressScheduledFunctions();
  }
}

type InComponent = {
  runInComponent: <T>(component: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<T>) => Promise<T>;
};

/** Like `t.run`, on the streaming component's tables. convex-test has it, but leaves it out of its types. */
export const runInStreaming = <T>(t: Backend, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<T>) =>
  (t as unknown as InComponent).runInComponent(STREAMING, run);

type Table = keyof typeof schema.tables;
export const TABLES = Object.keys(schema.tables) as Table[];
export const isTable = (name: string) => name in schema.tables;

/** The tables convex-test keeps apart from the app's own: files, jobs, and the text of replies being written. */
export const SYSTEM_TABLES = ["_scheduled_functions", "_storage"] as const;
export const STREAMING_TABLES = Object.keys(streamingSchema.tables);

const fieldsOf = (table: Table) =>
  (schema.tables[table].validator as { fields: Record<string, { isOptional: "optional" | "required" }> }).fields;

/** Tables whose rows belong to one person, who keeps them when they change company. A chat only may name a workspace. */
export const PERSONAL_TABLES = TABLES.filter(
  (table) => "userId" in fieldsOf(table) && fieldsOf(table).workspaceId?.isOptional !== "required",
);

/** Tables whose rows belong to a workspace, and workspaces itself. */
export const WORKSPACE_TABLES = TABLES.filter(
  (table) => table === "workspaces" || ("workspaceId" in fieldsOf(table) && !PERSONAL_TABLES.includes(table)),
);

/** Chats, the folders they are kept in, and tables whose rows belong to a chat. */
export const CHAT_TABLES = TABLES.filter((table) => ["threads", "folders"].includes(table) || "threadId" in fieldsOf(table));
/** What an argument for one of their ids is called, for functions that take it as plain text. */
export const CHAT_ID = /^(thread|folder|message|assistant|document|html|queued|approval)Ids?$/;

type AppFunction = {
  file: string;
  /** For a web route, how it is asked and where it is. */
  name: string;
  isPublic: boolean;
  args: string[];
  optional: string[];
  idTables: Table[];
};

type Registered = {
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  isPublic?: boolean;
  exportArgs?: () => string;
};

/** Every query, mutation and action, public or internal, with its arguments and the tables they name. And every web route. */
export async function appFunctions(): Promise<AppFunction[]> {
  const modules = new Map<string, Record<string, unknown>>();
  for (const [file, path] of sources) modules.set(file, await import(path));

  const found: AppFunction[] = [];
  for (const [address, method, handler] of (modules.get("http")!.default as HttpRouter).getRoutes()) {
    // A browser asks OPTIONS by itself, before the call it is about to make.
    if (method === "OPTIONS") continue;
    const [file] = [...modules].find(([, exports]) => Object.values(exports).includes(handler)) ?? ["http"];
    found.push({ file, name: `${method} ${address}`, isPublic: true, args: [], optional: [], idTables: [] });
  }
  for (const [file, exports] of modules) {
    for (const [exported, value] of Object.entries(exports)) {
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
