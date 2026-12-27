import { makeFunctionReference } from "convex/server";

import {
  as,
  attempt,
  cancelScheduled,
  describeError,
  egressAttempts,
  emailOf,
  newBackend,
  PEOPLE,
  type ActorName,
  type Backend,
  type Outcome,
} from "./backend";
import type { RouteEntry, SurfaceEntry } from "./surface";
import {
  changes,
  markersIn,
  seedWorld,
  snapshot,
  type ValidatorJson,
  type World,
} from "./world";

/* One probe: a fresh backend, the seeded world, one call as one actor, and
   what that call did. The arguments are built from the function's own
   validator and aimed at the victim: every id argument is the id of a row
   the victim (or Acme) owns. */

export type ProbeResult = {
  outcome: Outcome;
  /** Markers from seeded rows in the answer or the error, as "table.field". */
  markers: string[];
  /** Tables the call changed, as "table: added|removed|changed". */
  changed: string[];
  /** URLs the call tried to fetch (all blocked by the harness). */
  egress: string[];
  /** Functions the call scheduled (all cancelled by the harness). */
  scheduled: string[];
};

type FieldJson = { fieldType: ValidatorJson; optional: boolean };

/** An id in convex-test's format that names no row. */
export function missingId(table: string): string {
  return `99999999${table}`;
}

function argFor(json: ValidatorJson, name: string, world: World, all: boolean): unknown {
  switch (json.type) {
    case "null":
      return null;
    case "boolean":
      return true;
    case "bigint":
      return 1n;
    case "bytes":
      return new ArrayBuffer(8);
    case "number":
      return name === "numItems" ? 5 : 1;
    case "string":
    case "any":
      if (name === "userId" || name === "owner" || name === "customerId") {
        return PEOPLE.victim.subject;
      }
      if (name === "email") return emailOf("victim");
      return "authz-probe";
    case "literal":
      return json.value;
    case "id":
      return world.rows[json.tableName] ?? missingId(json.tableName);
    case "array":
      return [argFor(json.value, name, world, all)];
    case "record":
      return {};
    case "union": {
      // A cursor starts at null; anything else takes the first shape offered.
      if (name === "cursor" && json.value.some((member) => member.type === "null")) return null;
      return argFor(json.value[0]!, name, world, all);
    }
    case "object":
      return objectFor(json.value, world, all);
  }
}

function objectFor(fields: Record<string, FieldJson>, world: World, all: boolean) {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (field.optional && !all) continue;
    out[name] = argFor(field.fieldType, name, world, all);
  }
  return out;
}

/**
 * Valid arguments for a function. `all` also fills every optional field,
 * which aims optional ids (a thread filter, a folder) at the victim too.
 */
export function argsFor(entry: SurfaceEntry, world: World, all = false): Record<string, unknown> {
  const json = entry.args as ValidatorJson | null;
  if (!json || json.type === "any") return {};
  if (json.type !== "object") {
    throw new Error(`authz probe: ${entry.key} takes ${json.type}, not an object`);
  }
  return objectFor(json.value, world, all);
}

function call(t: Backend, entry: SurfaceEntry, actor: ActorName, args: Record<string, unknown>) {
  const who = as(t, actor);
  if (entry.kind === "query") {
    return who.query(makeFunctionReference<"query">(entry.key), args);
  }
  if (entry.kind === "mutation") {
    return who.mutation(makeFunctionReference<"mutation">(entry.key), args);
  }
  if (entry.kind === "action") {
    return who.action(makeFunctionReference<"action">(entry.key), args);
  }
  throw new Error(`authz probe: ${entry.key} is an HTTP action; probe its route instead`);
}

/**
 * A seeded backend that is reused while calls leave it as they found it and
 * rebuilt after one that changed something, so every probe starts from the
 * same world without paying for a new one each time.
 */
export class Stage {
  private constructor(
    private readonly options: { full?: boolean },
    private t: Backend,
    private world: World,
    private before: Map<string, string>,
  ) {}

  static async open(options: { full?: boolean } = {}): Promise<Stage> {
    const { t, world, before } = await Stage.build(options);
    return new Stage(options, t, world, before);
  }

  private static async build(options: { full?: boolean }) {
    const t = newBackend();
    const world = await seedWorld(t, options);
    return { t, world, before: await snapshot(t) };
  }

  /** Runs one call against the stage and reports what it did. */
  async observe(run: (t: Backend, world: World) => Promise<Outcome>): Promise<ProbeResult> {
    const { t, world, before } = this;
    const egressBefore = egressAttempts().length;
    const outcome = await run(t, world);
    const scheduled = await cancelScheduled(t);
    const after = await snapshot(t);
    const touched = changes(before, after, world);
    if (touched.length > 0) {
      const fresh = await Stage.build(this.options);
      this.t = fresh.t;
      this.world = fresh.world;
      this.before = fresh.before;
    }
    const said =
      outcome.kind === "ok" ? outcome.value : outcome.kind === "error" ? outcome.message : outcome.code;
    return {
      outcome,
      markers: [...markersIn(said)].sort(),
      changed: touched.filter((line) => !line.startsWith("_scheduled_functions")),
      egress: egressAttempts().slice(egressBefore),
      scheduled,
    };
  }

  /** Calls one function as one actor. */
  async probe(
    entry: SurfaceEntry,
    actor: ActorName,
    options: { allArgs?: boolean; args?: (world: World) => Record<string, unknown> } = {},
  ): Promise<ProbeResult> {
    return await this.observe((t, world) =>
      attempt(() =>
        call(t, entry, actor, options.args?.(world) ?? argsFor(entry, world, options.allArgs)),
      ),
    );
  }
}

/** One call as one actor on a stage of its own. */
export async function probe(
  entry: SurfaceEntry,
  actor: ActorName,
  options: Parameters<Stage["probe"]>[2] & { full?: boolean } = {},
): Promise<ProbeResult> {
  return await (await Stage.open({ full: options.full })).probe(entry, actor, options);
}

/** Sends one request to an HTTP route as one actor against a fresh world. */
export async function probeRoute(
  route: Pick<RouteEntry, "path" | "method">,
  actor: ActorName,
  init: (world: World) => RequestInit & { query?: string } = () => ({}),
): Promise<ProbeResult & { status: number | null }> {
  let status: number | null = null;
  const stage = await Stage.open();
  const result = await stage.observe(async (t, world) => {
    const { query, ...request } = init(world);
    try {
      const response = await as(t, actor).fetch(`${route.path}${query ?? ""}`, {
        method: route.method,
        ...request,
      });
      status = response.status;
      const text = await response.text();
      if (response.status === 401 || response.status === 403) {
        let code = String(response.status);
        try {
          code = String((JSON.parse(text.trim().split("\n")[0]!) as { code?: unknown }).code ?? code);
        } catch {
          // Not JSON: the status is the refusal.
        }
        return { kind: "denied", code };
      }
      if (response.status >= 400) return { kind: "error", message: `${response.status} ${text}`.trim() };
      return { kind: "ok", value: text, empty: text.trim() === "" };
    } catch (error) {
      return { kind: "error", message: describeError(error).message };
    }
  });
  return { ...result, status };
}

/** One line per probe, for failure messages. */
export function summarize(result: ProbeResult): string {
  const { outcome } = result;
  const head =
    outcome.kind === "denied"
      ? `denied ${outcome.code}`
      : outcome.kind === "error"
        ? `error ${outcome.message.slice(0, 120)}`
        : outcome.empty
          ? "ok (empty)"
          : "ok (data)";
  const parts = [head];
  if (result.markers.length) parts.push(`markers ${result.markers.join(",")}`);
  if (result.changed.length) parts.push(`changed ${result.changed.join("; ")}`);
  if (result.egress.length) parts.push(`egress ${result.egress.length}`);
  if (result.scheduled.length) parts.push(`scheduled ${result.scheduled.join(",")}`);
  return parts.join(" | ");
}
