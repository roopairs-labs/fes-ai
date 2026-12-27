import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

import type { Id } from "../../../convex/_generated/dataModel";
import type { MutationCtx } from "../../../convex/_generated/server";
import {
  allRows,
  identityOf,
  openWorld,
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

type Kind = "query" | "mutation";
type Visibility = "public" | "internal";
type Reference = FunctionReference<Kind, Visibility>;
type Args = Record<string, unknown>;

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
};

export type Case<S = any> = CaseOptions & {
  name: string;
  kind: Kind;
  fn: Reference;
  args: (side: S) => Args;
};

type On<S> = {
  [K in Kind]: <A extends Args, const Sent extends A>(
    fn: FunctionReference<K, Visibility, A, any>,
    args: (side: S) => Sent,
    options?: CaseOptions,
  ) => Case<S>;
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

function caseBuilder<S>(kind: Kind) {
  return (fn: Reference, args: (side: S) => Args, options: CaseOptions = {}): Case<S> => ({
    ...options, name: getFunctionName(fn), kind, fn, args,
  });
}

export function defineArea<Seeded extends object>(spec: {
  files: string[];
  seed: (ctx: MutationCtx, side: Side) => Promise<Seeded>;
  cases: (on: On<Side & Seeded>) => Case<Side & Seeded>[];
  exempt?: Record<string, string>;
}): Area<Seeded> {
  const on = { query: caseBuilder("query"), mutation: caseBuilder("mutation") };
  return { files: spec.files, seed: spec.seed, cases: spec.cases(on as On<Side & Seeded>), exempt: spec.exempt ?? {} };
}

// --- Crossing two sides ------------------------------------------------------

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Every mix of the two argument objects: all of mine, their order in my workspace, my order in theirs, and so on. */
function crossings(own: Args, theirs: Args): { args: Args; crossed: string[] }[] {
  const differing = Object.keys(own).filter((key) => !same(own[key], theirs[key]));
  return Array.from({ length: 2 ** differing.length }, (_, mix) => {
    const crossed = differing.filter((_, bit) => (mix >> bit) & 1);
    return { args: { ...own, ...Object.fromEntries(crossed.map((key) => [key, theirs[key]])) }, crossed };
  });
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

async function call({ t, baseline }: World, caller: Person, { fn, kind }: Case, args: Args): Promise<Effect> {
  const client = t.withIdentity(identityOf(caller)) as unknown as Record<Kind, (fn: Reference, args: Args) => Promise<unknown>>;
  let answer: unknown;
  try {
    answer = await client[kind](fn, args);
  } catch (error) {
    // Convex rolls a refused mutation back, so there is nothing to compare.
    return { reply: { refused: error instanceof ConvexError ? error.data : (error as Error).message }, changes: [] };
  }
  if (kind === "query") return { reply: { answer }, changes: [] };
  // Jobs the call started are part of what it did.
  await t.finishAllScheduledFunctions(() => {});
  return { reply: { answer }, changes: changesBetween(baseline, await allRows(t)) };
}

/** Puts the rows back as they were. False when only a new world can, because a job was saved or a row is gone. */
async function undo({ t }: World, changes: Change[]): Promise<boolean> {
  if (changes.length === 0) return true;
  if (changes.some(({ after }) => !after || after.table === "_scheduled_functions")) return false;
  await t.run(async (ctx) => {
    for (const { id, before } of changes) {
      const row = id as Id<"workspaces">;
      if (!before) await ctx.db.delete(row);
      else {
        const { table: _, ...fields } = before;
        await ctx.db.replace(row, fields as never);
      }
    }
  });
  return true;
}

/** True when a value holds the id of an Acme row or person, other than ids the caller sent. */
function namesAcme({ acme, acmeIds }: World, value: unknown, sent: Args = {}): boolean {
  const { owner, admin, member } = acme.side;
  const [text, given] = [JSON.stringify(value ?? null), JSON.stringify(sent)];
  return [...acmeIds, owner.userId, admin.userId, member.userId].some((id) => text.includes(id) && !given.includes(id));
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

/** Makes the call from outside Acme in every way and returns what went wrong. */
export async function intrusions(setup: Setup, area: Area, test: Case): Promise<string[]> {
  const problems: string[] = [];
  let { world, withoutAcme } = await openWorlds(setup);
  const laterPage = await secondPage(world, test, insiderArgs(setup, area, test, world));
  for (const { who, caller, own, target } of world.intruders) {
    if (test.platformAdminMay && caller === platformAdmin) continue;
    const mixes = crossings(argsFrom(setup, area, test, own), { ...argsFrom(setup, area, test, target), ...laterPage });
    for (const { args, crossed } of mixes) {
      const seen = await call(world, caller, test, args);
      const alone = await call(withoutAcme, caller, test, args);
      const attempt = crossed.length > 0 ? `${who}, with Acme's ${crossed.join(" and ")}` : who;

      const acmeRows = seen.changes.filter(({ id }) => world.acmeIds.has(id));
      if (acmeRows.length > 0) problems.push(`${attempt}: changed Acme's rows ${JSON.stringify(acmeRows)}`);

      const otherRows = seen.changes.filter(({ id }) => !world.acmeIds.has(id));
      if (otherRows.some(({ after }) => namesAcme(world, after))) {
        problems.push(`${attempt}: saved a row that points at Acme ${JSON.stringify(otherRows)}`);
      }
      if (seatedTwice(world, seen.changes)) problems.push(`${attempt}: gave someone a second seat`);
      const [withAcme, without] = [{ ...seen, changes: otherRows }, alone].map((effect) => JSON.stringify(effect));
      if (withAcme !== without) {
        problems.push(`${attempt}: can tell Acme exists. With Acme: ${withAcme} Without: ${without}`);
      }
      const undone = withAcme === without && (await undo(world, seen.changes)) && (await undo(withoutAcme, alone.changes));
      if (!undone) ({ world, withoutAcme } = await openWorlds(setup));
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
  const world = await openWorld(setup);
  const args = insiderArgs(setup, area, test, world);
  const { reply, changes } = await call(world, insider(world, test), test, args);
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
