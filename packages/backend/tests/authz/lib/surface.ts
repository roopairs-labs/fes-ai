import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import http from "../../../convex/http";
import { isGuarded } from "../../../convex/membership/guard";
import {
  GATED_IN_IMPLEMENTATION,
  PUBLIC_ALLOWLIST,
} from "../../../convex/membership/publicAllowlist";

/* The backend's whole callable surface, read from the registered functions
   themselves (never from a hand-kept list): every query, mutation, action
   and HTTP action exported under convex/, plus every route in http.ts. */

export const CONVEX_DIR = join(import.meta.dir, "..", "..", "..", "convex");

type FunctionKind = "query" | "mutation" | "action" | "http";
type Visibility = "public" | "internal";

type Registered = {
  isPublic?: boolean;
  isInternal?: boolean;
  isHttp?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
  exportArgs?: () => string;
};

export type SurfaceEntry = {
  /** "module/path:exportName", the key Convex routes on. */
  key: string;
  module: string;
  name: string;
  kind: FunctionKind;
  visibility: Visibility;
  /** Built by a guarded builder from membership/guard.ts. */
  guarded: boolean;
  /** Named in membership/publicAllowlist.ts (PUBLIC_ALLOWLIST). */
  allowlisted: boolean;
  /** Named in GATED_IN_IMPLEMENTATION (library-built, gate inside). */
  gatedInImplementation: boolean;
  /** 1-based line of the export in its source file. */
  line: number;
  /** The args validator as Convex exports it (JSON), or null for HTTP. */
  args: unknown;
  registered: unknown;
};

export type RouteEntry = {
  path: string;
  method: string;
  /** The exported HTTP action behind the route, or null if not exported. */
  key: string | null;
};

function moduleFiles(dir: string = CONVEX_DIR): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (name === "_generated" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) out.push(...moduleFiles(path));
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".d.ts") &&
      !name.endsWith(".config.ts")
    ) {
      out.push(path);
    }
  }
  return out;
}

function kindOf(fn: Registered): FunctionKind | null {
  if (fn.isHttp) return "http";
  if (fn.isQuery) return "query";
  if (fn.isMutation) return "mutation";
  if (fn.isAction) return "action";
  return null;
}

function lineOf(source: string, name: string): number {
  const index = source.search(new RegExp(`export const ${name}\\b`));
  if (index < 0) return 0;
  return source.slice(0, index).split("\n").length;
}

let cached: Promise<{ entries: SurfaceEntry[]; routes: RouteEntry[] }> | null = null;

export function surface() {
  cached ??= build();
  return cached;
}

async function build() {
  const entries: SurfaceEntry[] = [];
  const byObject = new Map<unknown, string>();
  for (const file of moduleFiles()) {
    const module = relative(CONVEX_DIR, file).replace(/\\/g, "/").replace(/\.ts$/, "");
    const exports = (await import(file)) as Record<string, unknown>;
    const source = readFileSync(file, "utf8");
    for (const [name, value] of Object.entries(exports)) {
      if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
      const fn = value as Registered;
      const kind = kindOf(fn);
      if (!kind) continue;
      const key = `${module}:${name}`;
      byObject.set(value, key);
      const visibility: Visibility =
        kind === "http" || fn.isPublic === true ? "public" : "internal";
      entries.push({
        key,
        module,
        name,
        kind,
        visibility,
        guarded: isGuarded(value),
        allowlisted: key in PUBLIC_ALLOWLIST,
        gatedInImplementation: key in GATED_IN_IMPLEMENTATION,
        line: lineOf(source, name),
        args: kind === "http" || !fn.exportArgs ? null : JSON.parse(fn.exportArgs()),
        registered: value,
      });
    }
  }
  entries.sort((a, b) => a.key.localeCompare(b.key));
  const routes: RouteEntry[] = http
    .getRoutes()
    .map(([path, method, handler]) => ({ path, method, key: byObject.get(handler) ?? null }));
  return { entries, routes };
}

/** Every query, mutation and action a client can name. HTTP routes have their own tests. */
export async function publicFunctions(): Promise<SurfaceEntry[]> {
  const { entries } = await surface();
  return entries.filter((entry) => entry.visibility === "public" && entry.kind !== "http");
}

if (import.meta.main) {
  const { entries, routes } = await surface();
  const rows = entries.map(({ registered: _registered, ...rest }) => rest);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ entries: rows, routes }, null, 2));
  } else {
    const count = (f: (e: SurfaceEntry) => boolean) => entries.filter(f).length;
    console.log(`functions: ${entries.length}`);
    console.log(`  public: ${count((e) => e.visibility === "public")}`);
    console.log(`  internal: ${count((e) => e.visibility === "internal")}`);
    for (const kind of ["query", "mutation", "action", "http"] as const) {
      console.log(
        `  ${kind}: public ${count((e) => e.kind === kind && e.visibility === "public")}, internal ${count((e) => e.kind === kind && e.visibility === "internal")}`,
      );
    }
    console.log(`routes: ${routes.length}`);
  }
}
