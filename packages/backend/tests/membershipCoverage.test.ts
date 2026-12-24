import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import http from "../convex/http";
import { isGuarded } from "../convex/membership/guard";
import {
  GATED_IN_IMPLEMENTATION,
  PUBLIC_ALLOWLIST,
} from "../convex/membership/publicAllowlist";

/* Every public Convex function and every HTTP route must either run the
   membership gate (built with the guarded builders in membership/guard.ts,
   or, inside convex/membership, call requireMember / requirePlatformAdmin
   in its handler) or be named in membership/publicAllowlist.ts with a
   reason. A new endpoint that forgets fails here. */

const CONVEX = join(import.meta.dir, "..", "convex");

function moduleFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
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

type Registered = {
  isRegistered?: boolean;
  isPublic?: boolean;
  isInternal?: boolean;
  isHttp?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  isAction?: boolean;
};

const HANDLER_GUARDS = /\b(requireMember|requirePlatformAdmin)\(/;

function exportBlock(source: string, name: string): string {
  const start = source.indexOf(`export const ${name} =`);
  if (start < 0) return "";
  const next = source.indexOf("\nexport ", start + 1);
  return source.slice(start, next < 0 ? undefined : next);
}

let cached: ReturnType<typeof buildInventory> | null = null;
function inventory() {
  cached ??= buildInventory();
  return cached;
}

async function buildInventory() {
  const publicFns: Array<{ key: string; fn: Registered; file: string; source: string }> = [];
  const byObject = new Map<unknown, string>();
  for (const file of moduleFiles(CONVEX)) {
    const rel = relative(CONVEX, file).replace(/\\/g, "/").replace(/\.ts$/, "");
    const mod = (await import(file)) as Record<string, unknown>;
    const source = readFileSync(file, "utf8");
    for (const [name, value] of Object.entries(mod)) {
      const fn = value as Registered;
      if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
      // Generic builders don't set isRegistered; the kind flags are always there.
      if (!(fn.isQuery || fn.isMutation || fn.isAction || fn.isHttp)) continue;
      const key = `${rel}:${name}`;
      byObject.set(value, key);
      if (fn.isPublic === true || fn.isHttp === true) publicFns.push({ key, fn, file: rel, source });
    }
  }
  return { publicFns, byObject };
}

function isCovered(entry: { key: string; fn: Registered; file: string; source: string }): boolean {
  if (isGuarded(entry.fn)) return true;
  if (entry.key in PUBLIC_ALLOWLIST) return true;
  if (entry.key in GATED_IN_IMPLEMENTATION) {
    return entry.file === "autumn" && /identify: identifyCustomer/.test(entry.source) && /enforceAccess\(/.test(entry.source);
  }
  if (entry.file.startsWith("membership/")) {
    const name = entry.key.split(":")[1]!;
    return HANDLER_GUARDS.test(exportBlock(entry.source, name));
  }
  return false;
}

describe("membership coverage", () => {
  test("every public function is guarded or allowlisted", async () => {
    const { publicFns } = await inventory();
    expect(publicFns.length).toBeGreaterThan(150);
    const uncovered = publicFns.filter((entry) => !isCovered(entry)).map((e) => e.key);
    expect(uncovered).toEqual([]);
  });

  test("the threads and messages entry points are guarded by the builder", async () => {
    const { publicFns } = await inventory();
    for (const key of ["threads:listForCurrentUser", "messages:sendUserMessage", "inference:streamAssistant", "lockedInference:streamLockedTurn"]) {
      const entry = publicFns.find((e) => e.key === key);
      expect(entry && isGuarded(entry.fn)).toBe(true);
    }
  });

  test("allowlist entries exist, are public, are not guarded, and have reasons", async () => {
    const { publicFns } = await inventory();
    for (const [key, reason] of Object.entries(PUBLIC_ALLOWLIST)) {
      const entry = publicFns.find((e) => e.key === key);
      expect({ key, exists: Boolean(entry) }).toEqual({ key, exists: true });
      expect({ key, guarded: isGuarded(entry!.fn) }).toEqual({ key, guarded: false });
      expect(reason.trim().length).toBeGreaterThan(10);
    }
  });

  test("every HTTP route is guarded or allowlisted", async () => {
    const { byObject } = await inventory();
    const routes = http.getRoutes();
    expect(routes.length).toBeGreaterThan(5);
    const problems: string[] = [];
    for (const [path, method, handler] of routes) {
      const key = byObject.get(handler);
      if (!key) {
        problems.push(`${method} ${path}: handler is not an exported module function`);
        continue;
      }
      if (!isGuarded(handler) && !(key in PUBLIC_ALLOWLIST)) problems.push(`${method} ${path}: ${key}`);
    }
    expect(problems).toEqual([]);
  });

  test("no module outside membership/ builds public functions from the raw builders", () => {
    const raw = /export const (\w+) = (query|mutation|action|httpAction|queryGeneric|mutationGeneric|actionGeneric)\(/g;
    const offenders: string[] = [];
    for (const file of moduleFiles(CONVEX)) {
      const rel = relative(CONVEX, file).replace(/\\/g, "/").replace(/\.ts$/, "");
      if (rel.startsWith("membership/")) continue;
      const source = readFileSync(file, "utf8");
      if (!raw.test(source)) continue;
      raw.lastIndex = 0;
      const guardImport = /from "(\.\/|(\.\.\/)+)membership\/guard"/.test(source);
      for (const m of source.matchAll(raw)) {
        if (!guardImport) offenders.push(`${rel}:${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
