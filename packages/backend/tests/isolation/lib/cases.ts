import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

import type { Id } from "../../../convex/_generated/dataModel";
import type { MutationCtx } from "../../../convex/_generated/server";
import { isTable, runDueJobs, type Backend } from "./backend";
import {
  allRows,
  erase,
  identityOf,
  namedAtAcme,
  openWorlds,
  platformAdmin,
  type Person,
  type Row,
  type Rows,
  type Setup,
  type Side,
  type View,
  type World,
  viewAs,
} from "./world";

/* One case per way of calling a function: its arguments, written once as a
   function of a side. intrusions() crosses Acme's values into calls from
   outside Acme. controlProblem() makes the same call from inside. */

type FunctionKind = "query" | "mutation" | "action";
type Kind = FunctionKind | "route";
type Visibility = "public" | "internal";
type Reference = FunctionReference<FunctionKind, Visibility>;
type Args = Record<string, unknown>;
/** A web route: how it is asked and where it is. */
type Route = `${"GET" | "HEAD" | "POST"} /${string}`;

type CaseOptions = {
  /** Tells several cases for one function apart. */
  when?: string;
  /** Who makes the control call at Acme. Defaults to the owner. */
  as?: "platformAdmin";
  /** Why platform admins may do this in any workspace. */
  platformAdminMay?: string;
  /** For answers that carry no id: what shows the control call reached Acme. */
  acmeGets?: (answer: unknown) => boolean;
  /** For calls Acme is refused too: words in the refusal that only Acme's row can explain. */
  acmeIsRefused?: string;
  /** For internal functions: what the code fills in about its own caller, so nobody can point it at Acme. */
  ownOnly?: readonly string[];
};

export type Case<S = any> = CaseOptions & {
  name: string;
  kind: Kind;
  fn: Reference | Route;
  args: (side: S) => Args;
};

/** A function's arguments as a case writes them: a list in a literal is read-only. */
type Written<T> = T extends string ? T : T extends (infer Item)[] ? readonly Written<Item>[] : { [Key in keyof T]: Written<T[Key]> };

type On<S> = {
  [K in FunctionKind]: <A extends Args, const Sent extends Written<A>>(
    fn: FunctionReference<K, Visibility, A, any>,
    args: (side: S) => Sent,
    options?: CaseOptions,
  ) => Case<S>;
} & {
  /** Arguments go in the address for GET and HEAD, and in the body for POST. */
  route: (route: Route, args: (side: S) => Args, options?: CaseOptions) => Case<S>;
};

/** One part of the app: its rows, and every way its functions are called. */
export type Area<Seeded extends object = any> = {
  /** Convex files these cases answer for: every function in them needs a case or an exemption. */
  files: string[];
  /** Writes this area's rows for one side and returns the ids the cases name. */
  seed: (ctx: MutationCtx, side: Side) => Promise<Seeded>;
  cases: Case<Side & Seeded>[];
  /** Functions with no case, each with the reason. */
  exempt: Record<string, string>;
};

/** Convex answers HEAD with the route for GET. */
const nameOf = (fn: Reference | Route) => (typeof fn === "string" ? fn.replace(/^HEAD/, "GET") : getFunctionName(fn));

function caseBuilder<S>(kind: Kind) {
  return (fn: Reference | Route, args: (side: S) => Args, options: CaseOptions = {}): Case<S> => ({
    ...options, name: nameOf(fn), kind, fn, args,
  });
}

export function defineArea<Seeded extends object>(spec: {
  files: string[];
  seed: (ctx: MutationCtx, side: Side) => Promise<Seeded>;
  cases: (on: On<Side & Seeded>) => Case<Side & Seeded>[];
  exempt?: Record<string, string>;
}): Area<Seeded> {
  const on = {
    query: caseBuilder("query"), mutation: caseBuilder("mutation"), action: caseBuilder("action"), route: caseBuilder("route"),
  };
  return { files: spec.files, seed: spec.seed, cases: spec.cases(on as On<Side & Seeded>), exempt: spec.exempt ?? {} };
}

// --- Crossing two sides ------------------------------------------------------

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Crossing = { args: Args; crossed: string[] };

/** Every mix of the two argument objects: all of mine, their order in my workspace, my order in theirs, and so on. */
function crossings(own: Args, theirs: Args): Crossing[] {
  const differing = Object.keys(own).filter((key) => !same(own[key], theirs[key]));
  return differing.reduce<Crossing[]>(
    (mixes, key) => {
      const [mine, other] = [own[key], theirs[key]];
      const swaps = [{ value: other, crossed: key }];
      // A check of the first in a list says nothing about the rest.
      if (Array.isArray(mine) && Array.isArray(other)) swaps.push({ value: [...mine, ...other], crossed: `${key} after their own` });
      return mixes.flatMap((mix) => [
        mix,
        ...swaps.map(({ value, crossed }) => ({ args: { ...mix.args, [key]: value }, crossed: [...mix.crossed, crossed] })),
      ]);
    },
    [{ args: own, crossed: [] }],
  );
}

// --- Making a call and seeing what it did ------------------------------------

type Change = { id: string; before?: Row; after?: Row };
type Reply = { answer: unknown } | { refused: unknown };
type Effect = { reply: Reply; changes: Change[] };

function changesBetween(before: Rows, after: Rows): Change[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((id) => ({ id, before: before.get(id), after: after.get(id) }))
    .filter((change) => !same(change.before, change.after));
}

type Client = Record<FunctionKind, (fn: Reference, args: Args) => Promise<unknown>> & Pick<Backend, "fetch">;

/** Everything a web route sends back. */
async function visit(client: Client, route: Route, args: Args) {
  const [method, path] = route.split(" ") as [string, string];
  const response =
    method === "POST"
      ? await client.fetch(path, { method, body: JSON.stringify(args) })
      : await client.fetch(`${path}?${new URLSearchParams(args as Record<string, string>)}`, { method });
  return { status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() };
}

async function call({ t, baseline }: World, caller: Person, { fn, kind }: Case, args: Args): Promise<Effect> {
  const client = t.withIdentity(identityOf(caller)) as unknown as Client;
  let reply: Reply;
  try {
    reply = { answer: typeof fn === "string" ? await visit(client, fn, args) : await client[kind as FunctionKind](fn, args) };
  } catch (error) {
    reply = { refused: error instanceof ConvexError ? error.data : (error as Error).message };
  }
  // Queries write nothing, and Convex rolls a refused mutation back. An action keeps what it wrote before it failed.
  if (kind === "query" || (kind === "mutation" && "refused" in reply)) return { reply, changes: [] };
  // Jobs the call started are part of what it did.
  await runDueJobs(t);
  return { reply, changes: changesBetween(baseline, await allRows(t)) };
}

const isJob = ({ table }: Row) => table === "_scheduled_functions";

/** Puts the rows back as they were. Jobs stay, called off if they were for later. False when a row is gone, which only a new world can undo. */
async function undo({ t, baseline }: World, changes: Change[]): Promise<boolean> {
  if (changes.some(({ before, after }) => !after || (before && !isTable(before.table)))) return false;
  const added = changes.flatMap(({ before, after }) => (before ? [] : [after!]));
  await erase(t, added.filter((row) => !isJob(row)));
  await t.run(async (ctx) => {
    for (const job of added.filter(isJob)) {
      const waiting = (job.state as { kind: string }).kind === "pending";
      if (waiting) await ctx.scheduler.cancel(job._id as Id<"_scheduled_functions">);
      baseline.set(job._id, waiting ? { ...job, state: { kind: "canceled" } } : job);
    }
    for (const { before } of changes) {
      if (!before) continue;
      const { table: _, ...fields } = before;
      await ctx.db.replace(before._id as Id<"workspaces">, fields as never);
    }
  });
  return true;
}

/** convex-test's ids: a number, then the table, 32 characters in all. */
const ID = /\b(?=\w{32}\b)\d+([a-z_]\w*)\b/gi;

/** What a call did, as text. New rows go by their table, since a number says only how many calls came before. */
function describe({ baseline, acmeIds }: World, { reply, changes }: Effect): string {
  const text = (value: unknown) =>
    JSON.stringify(value).replace(ID, (id, table) => (baseline.has(id) || acmeIds.has(id) ? id : `new ${table}`));
  const rows = changes.map(({ before, after }) => text({ before, after: before ? after : { ...after, _creationTime: "now" } }));
  return `${text(reply)}, changes: [${rows.sort().join(", ")}]`;
}

/** True when a value names a row or person at Acme that was not `known` before. */
function namesAcme(world: World, value: unknown, known?: unknown): boolean {
  const before = namedAtAcme(world, known);
  return namedAtAcme(world, value).some((id) => !before.includes(id));
}

/** A person holds one seat. A second one could pull somebody out of Acme. */
function seatedTwice({ baseline }: World, changes: Change[]): boolean {
  const rows = new Map<string, Row | undefined>(baseline);
  for (const { id, after } of changes) rows.set(id, after);
  const seated = [...rows.values()]
    .filter((row) => row?.table === "memberships" && row.status === "active")
    .map((row) => row!.userId);
  return new Set(seated).size < seated.length;
}

// --- The two questions every case answers ------------------------------------

/** A case's arguments with the ids one side holds. */
export const argsFrom = ({ areas }: Setup, area: Area, test: Case, { side, seeded }: View): Args =>
  test.args({ ...side, ...seeded[areas.indexOf(area)] });

const insider = (world: World, test: Case) => (test.as === "platformAdmin" ? platformAdmin : world.acme.side.owner);
const insiderArgs = (setup: Setup, area: Area, test: Case, world: World) =>
  argsFrom(setup, area, test, viewAs(world.acme, { me: insider(world, test) }));

/** Where the second page of Acme's list starts. Someone who left Acme can hold that as easily as an id. */
async function secondPage(world: World, test: Case, args: Args): Promise<Args> {
  if (!("paginationOpts" in args)) return {};
  const { reply } = await call(world, insider(world, test), test, { ...args, paginationOpts: { numItems: 1, cursor: null } });
  const first = "answer" in reply && (reply.answer as { isDone: boolean; continueCursor: string });
  if (!first || first.isDone) throw new Error(`${test.name} needs two pages at Acme: ${JSON.stringify(reply)}`);
  return { paginationOpts: { numItems: 10, cursor: first.continueCursor } };
}

type Worlds = Awaited<ReturnType<typeof openWorlds>>;

/** Opening a world takes longer than using it, so each pair serves call after call for as long as undo() can put it back. */
const opened = new WeakMap<Setup, Map<Person | undefined, Worlds>>();

async function worldsFor(setup: Setup, leaver?: Person): Promise<Worlds> {
  const kept = opened.get(setup) ?? new Map<Person | undefined, Worlds>();
  const worlds = kept.get(leaver) ?? (await openWorlds(setup, leaver));
  opened.set(setup, kept.set(leaver, worlds));
  return worlds;
}

const discard = (setup: Setup, leaver?: Person) => opened.get(setup)!.delete(leaver);

/** Makes the call from outside Acme in every way and returns what went wrong. */
export async function intrusions(setup: Setup, area: Area, test: Case): Promise<string[]> {
  const problems: string[] = [];
  const { world: first } = await worldsFor(setup);
  const laterPage = await secondPage(first, test, insiderArgs(setup, area, test, first));
  for (const { who, caller, leftAcme, own, target } of first.intruders) {
    if (test.platformAdminMay && caller === platformAdmin) continue;
    const leaver = leftAcme ? caller : undefined;
    const mine = argsFrom(setup, area, test, own);
    const theirs = { ...argsFrom(setup, area, test, target), ...laterPage };
    for (const name of test.ownOnly ?? []) theirs[name] = mine[name];
    for (const { args, crossed } of crossings(mine, theirs)) {
      const { world, withoutAcme } = await worldsFor(setup, leaver);
      const seen = await call(world, caller, test, args);
      const alone = await call(withoutAcme, caller, test, args);
      const attempt = crossed.length > 0 ? `${who}, with Acme's ${crossed.join(" and ")}` : who;

      const acmeRows = seen.changes.filter(({ id }) => world.acmeIds.has(id));
      if (acmeRows.length > 0) problems.push(`${attempt}: changed Acme's rows ${JSON.stringify(acmeRows)}`);

      const otherRows = seen.changes.filter(({ id }) => !world.acmeIds.has(id));
      if (otherRows.some(({ before, after }) => namesAcme(world, after, before))) {
        problems.push(`${attempt}: saved a row that points at Acme ${JSON.stringify(otherRows)}`);
      }
      if (seatedTwice(world, seen.changes)) problems.push(`${attempt}: gave someone a second seat`);
      const [withAcme, without] = [describe(world, { ...seen, changes: otherRows }), describe(withoutAcme, alone)];
      if (withAcme !== without) {
        problems.push(`${attempt}: can tell Acme exists. With Acme: ${withAcme} Without: ${without}`);
      }
      const undone = (await undo(world, seen.changes)) && (await undo(withoutAcme, alone.changes));
      if (!undone) discard(setup, leaver);
    }
  }
  return problems;
}

/**
 * The same call from inside Acme. It has to reach Acme's data, and to work
 * unless the case says why not. If it does not, intrusions() was refused for
 * some other reason and proves nothing. Returns what is missing, or null.
 */
export async function controlProblem(setup: Setup, area: Area, test: Case): Promise<string | null> {
  const { world } = await worldsFor(setup);
  const args = insiderArgs(setup, area, test, world);
  const { reply, changes } = await call(world, insider(world, test), test, args);
  if (!(await undo(world, changes))) discard(setup);
  if ("refused" in reply) {
    const refusal = JSON.stringify(reply.refused);
    return test.acmeIsRefused && refusal.includes(test.acmeIsRefused) ? null : `refused at Acme: ${refusal}`;
  }
  if (test.acmeIsRefused) return `allowed at Acme: ${JSON.stringify(reply.answer)}`;
  const reached =
    changes.some(({ id, after }) => world.acmeIds.has(id) || namesAcme(world, after)) ||
    (test.acmeGets ? test.acmeGets(reply.answer) : namesAcme(world, reply.answer, args));
  return reached ? null : `did not reach Acme's data: ${JSON.stringify(reply.answer)}`;
}
