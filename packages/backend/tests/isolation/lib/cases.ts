import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";

import type { MutationCtx } from "../../../convex/_generated/server";
import {
  allRows,
  identityOf,
  openWorld,
  openWorlds,
  platformAdmin,
  type Person,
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
type Reference = FunctionReference<Kind, "public">;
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
};

export type Case<S = any> = CaseOptions & {
  name: string;
  kind: Kind;
  fn: Reference;
  args: (side: S) => Args;
};

type On<S> = {
  [K in Kind]: <A extends Args, const Sent extends A>(
    fn: FunctionReference<K, "public", A, any>,
    args: (side: S) => Sent,
    options?: CaseOptions,
  ) => Case<S>;
};

/** One part of the app: its rows, and every way its functions are called. */
export type Area<Seeded extends object = any> = {
  /** Convex files these cases answer for: every public function in them needs a case or an exemption. */
  files: string[];
  /** Writes this area's rows for one side and returns the ids the cases name. */
  seed: (ctx: MutationCtx, side: Side) => Promise<Seeded>;
  cases: Case<Side & Seeded>[];
  /** Public functions with no case, each with the reason. */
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

type Change = { id: string; before?: unknown; after?: unknown };
type Reply = { answer: unknown } | { refused: unknown };
type Effect = { reply: Reply; changes: Change[] };

/** A new invite's link and its hash are random. Everything else repeats exactly. */
const withoutTokens = <V>(value: V): V =>
  JSON.parse(JSON.stringify(value).replace(/(\/invite\/|"tokenHash":")[\w-]{43}/g, "$1<token>")) as V;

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
  const changes = kind === "query" ? [] : changesBetween(baseline, await allRows(t));
  return withoutTokens({ reply: { answer }, changes });
}

/** True when a value holds the id of an Acme row or person, other than ids the caller sent. */
function namesAcme({ acme, acmeIds }: World, value: unknown, sent: Args = {}): boolean {
  const { owner, admin, member } = acme.side;
  const [text, given] = [JSON.stringify(value ?? null), JSON.stringify(sent)];
  return [...acmeIds, owner.userId, admin.userId, member.userId].some((id) => text.includes(id) && !given.includes(id));
}

// --- The two questions every case answers ------------------------------------

/** A case's arguments with the ids one side holds. */
export const argsFrom = ({ areas }: Setup, area: Area, test: Case, { side, seeded }: View): Args =>
  test.args({ ...side, ...seeded[areas.indexOf(area)] });

/** Makes the call from outside Acme in every way and returns what went wrong. */
export async function intrusions(setup: Setup, area: Area, test: Case): Promise<string[]> {
  const problems: string[] = [];
  let { world, withoutAcme } = await openWorlds(setup);
  for (const { who, caller, own, target } of world.intruders) {
    if (test.platformAdminMay && caller === platformAdmin) continue;
    const mixes = crossings(argsFrom(setup, area, test, own), argsFrom(setup, area, test, target));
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
      const [withAcme, without] = [{ ...seen, changes: otherRows }, alone].map((effect) => JSON.stringify(effect));
      if (withAcme !== without) {
        problems.push(`${attempt}: can tell Acme exists. With Acme: ${withAcme} Without: ${without}`);
      }
      if (seen.changes.length + alone.changes.length > 0) ({ world, withoutAcme } = await openWorlds(setup));
    }
  }
  return problems;
}

/**
 * The same call from inside Acme. It has to work and to reach Acme's data. If
 * it does not, intrusions() was refused for some other reason and proves
 * nothing. Returns what is missing, or null.
 */
export async function controlProblem(setup: Setup, area: Area, test: Case): Promise<string | null> {
  const world = await openWorld(setup);
  const caller = test.as === "platformAdmin" ? platformAdmin : world.acme.side.owner;
  const args = argsFrom(setup, area, test, viewAs(world.acme, { me: caller }));
  const { reply, changes } = await call(world, caller, test, args);
  if ("refused" in reply) return `refused at Acme: ${JSON.stringify(reply.refused)}`;
  const reached =
    changes.some(({ id, after }) => world.acmeIds.has(id) || namesAcme(world, after)) ||
    (test.acmeGets ? test.acmeGets(reply.answer) : namesAcme(world, reply.answer, args));
  return reached ? null : `did not reach Acme's data: ${JSON.stringify(reply.answer)}`;
}
