import { makeFunctionReference } from "convex/server";

import { planNotice } from "../../../convex/aiPlans/notice";

import {
  as,
  attempt,
  cancelScheduled,
  egressAttempts,
  emailOf,
  newBackend,
  PEOPLE,
  requestsSent,
  type ActorName,
  type Backend,
  type Outcome,
} from "./backend";
import type { SurfaceEntry } from "./surface";
import {
  changes,
  markersIn,
  namesVictim,
  seedWorld,
  snapshot,
  type ValidatorJson,
  type World,
} from "./world";

/* One probe: a fresh backend, the seeded world, one call as one actor, and
   what that call did. The arguments are built from the function's own
   validator and aimed at the victim: every id argument is the id of a row
   the victim (or Acme) owns, and only what says who is calling is the
   caller's own. */

export type ProbeResult = {
  outcome: Outcome;
  /** Markers in the answer or the error that aren't the caller's own (markersIn). */
  markers: string[];
  /** Tables the call changed, as "table: added|removed|changed". */
  changed: string[];
  /** URLs the call tried to fetch (blocked by the harness, lib/backend.ts). */
  egress: string[];
  /** Functions the call scheduled (all cancelled by the harness). */
  scheduled: string[];
  /** The jobs and requests among those that name the victim, as their text. */
  aboutVictim: string[];
};

/** A request to an HTTP route: its path with any query, and the rest of the init. */
export type RouteCall = RequestInit & { path: string };
/** `outcome` carries the body's text whatever the status, and an error only if the route threw. */
type RouteResult = ProbeResult & { status: number };

type FieldJson = { fieldType: ValidatorJson; optional: boolean };

/** An id in convex-test's format that names no row. */
function missingId(table: string): string {
  return `99999999${table}`;
}

/** Who is calling what, on which rows. `all` fills the optional arguments too. */
type Aim = { key: string; caller: ActorName; world: World; all: boolean };

const victim = () => PEOPLE.victim.subject;
/** The account a tab thinks it is signed in to. */
const self = ({ caller }: Aim) => (caller === "visitor" ? "nobody" : PEOPLE[caller].subject);
const rowIn = (table: string) => ({ world }: Aim) => world.rows[table];
const SERVER = () => "https://tools.authz.test/mcp";

/** What an argument holds, by its name, or by function and name where the name
 *  alone doesn't say. Any other argument is made up from its type. */
const HOLDS: Readonly<Record<string, (aim: Aim) => unknown>> = {
  userId: victim,
  owner: victim,
  customerId: victim,
  targetUserId: victim,
  email: () => emailOf("victim"),
  expectedUserId: self,
  expectedActorUserId: self,
  expectedCreator: self,
  // Rows named in plain text, not by an id argument.
  threadId: rowIn("threads"),
  agentId: rowIn("agents"),
  agentKey: rowIn("agents"),
  "agents:getAgent key": rowIn("agents"),
  "integrations:getRequest id": rowIn("integrations"),
  "procurement:orderById id": rowIn("purchaseOrders"),
  "skills:getRequest id": rowIn("skills"),
  // What a function checks before it looks at any row.
  numItems: () => 5,
  cursor: () => null,
  endCursor: () => null,
  url: SERVER,
  mcpUrl: SERVER,
  iconSvg: () => "<svg></svg>",
  slug: () => "authz/probe",
  productId: () => "free",
  "workspaceModules:setMember enabled": () => false,
  // Connecting a plan is refused unless the notice read is today's.
  "aiPlans/signIn:connect wording": () => planNotice("chatgpt").version,
};

function argFor(json: ValidatorJson, name: string, aim: Aim): unknown {
  const own = HOLDS[`${aim.key} ${name}`];
  if (own) return own(aim);
  if (HOLDS[name] && json.type !== "array" && json.type !== "object") return HOLDS[name](aim);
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
      return 1;
    case "string":
    case "any":
      return "authz-probe";
    case "literal":
      return json.value;
    case "id":
      return aim.world.rows[json.tableName] ?? missingId(json.tableName);
    case "array":
      return [argFor(json.value, name, aim)];
    case "record":
      return {};
    case "union":
      return argFor(json.value[0]!, name, aim);
    case "object":
      return objectFor(json.value, aim);
  }
}

function objectFor(fields: Record<string, FieldJson>, aim: Aim) {
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (field.optional && !aim.all) continue;
    out[name] = argFor(field.fieldType, name, aim);
  }
  return out;
}

/**
 * Valid arguments for a function. `all` also fills every optional field,
 * which aims optional ids (a thread filter, a folder) at the victim too.
 */
function argsFor(entry: SurfaceEntry, aim: Omit<Aim, "key">): Record<string, unknown> {
  const json = entry.args as ValidatorJson | null;
  if (!json || json.type === "any") return {};
  if (json.type !== "object") {
    throw new Error(`authz probe: ${entry.key} takes ${json.type}, not an object`);
  }
  return objectFor(json.value, { ...aim, key: entry.key });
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
  throw new Error(`authz probe: ${entry.key} is an HTTP action, which has no arguments to build`);
}

/** `prepare` adds to the seeded world, each time it is built. */
type StageOptions = { full?: boolean; prepare?: (t: Backend) => Promise<void> };

/**
 * A seeded backend that is reused while calls leave it as they found it and
 * rebuilt after one that changed something, so every probe starts from the
 * same world without paying for a new one each time.
 */
export class Stage {
  private constructor(
    private readonly options: StageOptions,
    private t: Backend,
    private world: World,
    private before: Map<string, string>,
  ) {}

  static async open(options: StageOptions = {}): Promise<Stage> {
    const { t, world, before } = await Stage.build(options);
    return new Stage(options, t, world, before);
  }

  private static async build({ prepare, ...options }: StageOptions) {
    const t = newBackend();
    const world = await seedWorld(t, options);
    await prepare?.(t);
    return { t, world, before: await snapshot(t) };
  }

  /** Runs one call as `caller` against the stage and reports what it did. */
  async observe(
    run: (t: Backend, world: World) => Promise<Outcome>,
    caller?: ActorName,
  ): Promise<ProbeResult> {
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
    const jobs = [...after].filter(([key]) => key.startsWith("_scheduled_functions/") && !before.has(key));
    const sent = [...jobs.map(([, text]) => text), ...requestsSent().slice(egressBefore)];
    return {
      outcome,
      markers: [...markersIn(outcome, caller)].sort(),
      changed: touched.filter((line) => !line.startsWith("_scheduled_functions")),
      egress: egressAttempts().slice(egressBefore),
      scheduled,
      aboutVictim: sent.filter((text) => namesVictim(text, world)),
    };
  }

  /** Sends one request to an HTTP route as one actor. */
  async request(actor: ActorName, build: (world: World) => RouteCall): Promise<RouteResult> {
    let status = 0;
    const result = await this.observe((t, world) =>
      attempt(async () => {
        const { path, ...init } = build(world);
        const response = await as(t, actor).fetch(path, init);
        status = response.status;
        return await response.text();
      }),
      actor,
    );
    return { ...result, status };
  }

  /** Calls one function as one actor. */
  async probe(
    entry: SurfaceEntry,
    actor: ActorName,
    options: { allArgs?: boolean; args?: (world: World) => Record<string, unknown> } = {},
  ): Promise<ProbeResult> {
    const aim = { caller: actor, all: options.allArgs ?? false };
    return await this.observe(
      (t, world) => attempt(() => call(t, entry, actor, options.args?.(world) ?? argsFor(entry, { ...aim, world }))),
      actor,
    );
  }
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
