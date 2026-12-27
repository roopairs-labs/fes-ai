/* Fixture lookup for the fake Convex client. Keys are Convex function names
   as getFunctionName prints them ("membership/access:me"). A fixture is a
   value or a function of (args, scenario). Results are cached per name and
   args so hooks see a stable identity, like the real client's cache. */
import { readScenario, type FxScenario } from "./scenario";
import { ACTIONS, MUTATIONS, QUERIES } from "./fixtures";

export type FxContext = { scenario: FxScenario };
export type Fixture = unknown | ((args: Record<string, unknown>, context: FxContext) => unknown);

type Log = {
  missing: Record<string, number>;
  queries: Record<string, number>;
  calls: Array<{ kind: string; name: string; args: unknown }>;
};

function log(): Log {
  const scope = globalThis as unknown as { __fx?: Log };
  if (!scope.__fx) scope.__fx = { missing: {}, queries: {}, calls: [] };
  return scope.__fx;
}

const cache = new Map<string, unknown>();

function resolve(table: Record<string, Fixture>, name: string, args: Record<string, unknown>) {
  const fixture = table[name];
  return typeof fixture === "function"
    ? (fixture as (a: Record<string, unknown>, c: FxContext) => unknown)(args, { scenario: readScenario() })
    : fixture;
}

export function resolveQuery(name: string, args: Record<string, unknown>): unknown {
  const key = name + "|" + JSON.stringify(args);
  if (cache.has(key)) {
    const hit = cache.get(key);
    if (hit instanceof Error) throw hit;
    return hit;
  }
  const record = log();
  record.queries[name] = (record.queries[name] ?? 0) + 1;
  if (!(name in QUERIES)) {
    record.missing[name] = (record.missing[name] ?? 0) + 1;
    cache.set(key, undefined);
    return undefined;
  }
  let value: unknown;
  try {
    value = resolve(QUERIES, name, args);
  } catch (error) {
    value = error instanceof Error ? error : new Error(String(error));
  }
  cache.set(key, value);
  if (value instanceof Error) throw value;
  return value;
}

export function noteCall(kind: string, name: string, args: unknown) {
  log().calls.push({ kind, name, args });
}

export async function resolveMutation(name: string, args: Record<string, unknown>) {
  if (!(name in MUTATIONS)) return null;
  return resolve(MUTATIONS, name, args);
}

export async function resolveAction(name: string, args: Record<string, unknown>) {
  if (!(name in ACTIONS)) {
    const record = log();
    record.missing["action " + name] = (record.missing["action " + name] ?? 0) + 1;
    return null;
  }
  return resolve(ACTIONS, name, args);
}
