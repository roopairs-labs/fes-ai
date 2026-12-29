import { afterEach, beforeEach, setDefaultTimeout, setSystemTime, spyOn } from "bun:test";

import type { Id } from "../../../convex/_generated/dataModel";
import type { MutationCtx } from "../../../convex/_generated/server";
import { BINDING_READ_ALLOWLIST } from "../../../convex/agentKit/policy";
import {
  createBackend,
  PERSONAL_TABLES,
  runInStreaming,
  STREAMING_TABLES,
  SYSTEM_TABLES,
  TABLES,
  WORKSPACE_TABLES,
  type Backend,
  type FunctionFiles,
} from "./backend";
import type { Area } from "./cases";

/* Two companies on one backend. Acme is what nobody else may reach. openWorlds
   returns the same world twice, once as it is and once with every Acme row
   erased, so a test can ask whether an intruder could tell the difference. */

export const NOW = Date.UTC(2026, 11, 1, 12);

export type Person = { userId: string; email: string; name: string };

export type Side = {
  company: "Acme" | "Beta";
  /** Unique text for keys and links. Never an id, so a copied key does not read as a pointer. */
  tag: string;
  workspaceId: Id<"workspaces">;
  owner: Person;
  admin: Person;
  member: Person;
  ownerSeat: Id<"memberships">;
  memberSeat: Id<"memberships">;
  /** The caller these arguments belong to. Seeded rows are written by them. */
  me: Person;
  /** A chat of theirs. */
  thread: Id<"threads">;
};

/** A side as one person there knows it, and what each area seeded for it, in the order of the areas. */
export type View = { side: Side; seeded: object[] };

/** Someone outside Acme: the ids they hold where they sit, and the Acme ids they try. */
type Intruder = { who: string; caller: Person; leftAcme?: boolean; own: View; target: View };

export type Row = Record<string, unknown> & { _id: string; table: string };
export type Rows = Map<string, Row>;

export type World = {
  t: Backend;
  acme: View;
  intruders: Intruder[];
  /** Every row of Acme's, and of the people there. */
  acmeIds: Set<string>;
  baseline: Rows;
};

export type Setup = { areas: Area[]; planted?: FunctionFiles };

function person(company: string, name: string): Person {
  return {
    userId: `user_${company.toLowerCase()}_${name}`,
    email: `${name}@${company.toLowerCase()}.test`,
    name: `${company} ${name}`,
  };
}

export const platformAdmin = person("Platform", "admin");
export const PARTS_APP_URL = "https://parts.test";

/** Admins at Acme until they were removed. Both now sit at Beta, and only a seat says what they are called. */
const LEFT_ACME = [
  { who: "someone who left Acme and now owns Beta", caller: person("Former", "owner"), role: "owner" },
  { who: "someone who left Acme and is now a member at Beta", caller: person("Former", "member"), role: "member" },
] as const;
/** An admin at Beta until they were removed. Beta must not learn that they now sit at Acme. */
const LEFT_BETA = person("Departed", "colleague");

export function identityOf({ userId }: Person) {
  const issuer = "https://test.fes.ai";
  return { subject: userId, issuer, tokenIdentifier: `${issuer}|${userId}` };
}

/** Every switch the covered code reads, turned on, so nothing is closed by a flag alone. */
export const SETTINGS: Record<string, string> = {
  FES_ACCESS_MODE: "invite_only",
  FES_THREAD_AUDIENCES: "on",
  FES_PLATFORM_ADMIN_USER_IDS: platformAdmin.userId,
  FES_OWNER_EMAILS: platformAdmin.email,
  FES_CONNECTED_APPS: JSON.stringify([{ mcpUrl: PARTS_APP_URL, partialApprovals: { update_order: { changes: "changes" } } }]),
  OPENROUTER_API_KEY: "placeholder-not-a-key",
  COMPOSIO_API_KEY: "placeholder-not-a-key",
  // No billing, which counts everyone as paid.
  AUTUMN_SECRET_KEY: "",
  FES_WORKSPACE_BILLING: "on",
  SITE_URL: "https://fes.test",
  FES_COMPANY_KEY: "on",
  FES_INVITE_EMAIL: "on",
  FES_OWN_KEYS: "openai,anthropic",
  RESEND_API_KEY: "made-up",
  RESEND_FROM_EMAIL: "invites@fes.test",
};

/** What a visual may read from an app by itself. The app allows nothing yet, so here one thing is. */
const liveReads = BINDING_READ_ALLOWLIST as Record<string, readonly string[]>;

/**
 * The settings, one access mode, a clock that stands still, random values that
 * repeat and no network, so the same call in two worlds gives the same answer
 * unless the worlds differ. One test opens many worlds, so each gets as long as
 * vitest.config.ts allows, not bun's 5 seconds.
 */
export function applySettings(accessMode: "invite_only" | "public") {
  setDefaultTimeout(30_000);
  const settings = { ...SETTINGS, FES_ACCESS_MODE: accessMode };
  let before: [string, string | undefined][] = [];
  let spies: { mockRestore: () => void }[] = [];
  let realFetch: typeof fetch;
  beforeEach(() => {
    before = Object.keys(settings).map((name) => [name, process.env[name]]);
    Object.assign(process.env, settings);
    liveReads.books = ["list_orders"];
    setSystemTime(NOW);
    spies = [
      spyOn(crypto, "getRandomValues").mockImplementation(<T,>(bytes: T) => (bytes as Uint8Array).fill(7) as T),
      spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000007"),
      spyOn(Math, "random").mockReturnValue(0.7),
    ];
    realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("The isolation suite makes no network calls.");
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    delete liveReads.books;
    setSystemTime();
    for (const spy of spies) spy.mockRestore();
    globalThis.fetch = realFetch;
  });
}

async function seat(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  { userId, email, name }: Person,
  role: "owner" | "admin" | "member",
  status: "active" | "removed" = "active",
) {
  return await ctx.db.insert("memberships", {
    workspaceId, userId, email, name, role, status, createdAt: NOW, updatedAt: NOW,
  });
}

export async function mirrorEmail(ctx: MutationCtx, { userId, email, name }: Omit<Person, "name"> & { name?: string }) {
  await ctx.db.insert("clerkUsers", {
    subject: userId, primaryEmail: email, primaryEmailVerified: true, name, eventAt: NOW, updatedAt: NOW,
  });
}

async function seedCompany(ctx: MutationCtx, company: Side["company"]): Promise<Omit<Side, "thread">> {
  const [owner, admin, member] = [person(company, "owner"), person(company, "admin"), person(company, "member")];
  const workspaceId = await ctx.db.insert("workspaces", {
    name: `${company} Refrigeration`, ownerUserId: owner.userId, createdAt: NOW, kind: "company",
  });
  const ownerSeat = await seat(ctx, workspaceId, owner, "owner");
  await seat(ctx, workspaceId, admin, "admin");
  const memberSeat = await seat(ctx, workspaceId, member, "member");
  for (const who of [owner, admin, member]) await mirrorEmail(ctx, who);
  return { company, tag: company.toLowerCase(), workspaceId, owner, admin, member, ownerSeat, memberSeat, me: owner };
}

async function seedThread(ctx: MutationCtx, { workspaceId, me }: Omit<Side, "thread">, audience: "private" | "workspace") {
  return await ctx.db.insert("threads", {
    userId: me.userId, title: `Walk-in quote, ${me.name}`, workspaceId, audience, createdAt: NOW, updatedAt: NOW,
  });
}

export async function allRows(t: Backend): Promise<Rows> {
  const rows: Rows = new Map();
  // Kept rather than returned: converting every row on its way out of `t.run` takes longer than reading it.
  const keep = (table: string, found: object[]) => {
    for (const row of found as Row[]) rows.set(row._id, { ...row, table });
  };
  await t.run(async (ctx) => {
    for (const table of TABLES) keep(table, await ctx.db.query(table).collect());
    for (const table of SYSTEM_TABLES) keep(table, await ctx.db.system.query(table).collect());
  });
  await runInStreaming(t, async (ctx) => {
    for (const table of STREAMING_TABLES) keep(table, await ctx.db.query(table).collect());
  });
  return rows;
}

/** Removes rows, whichever part of the backend keeps them. */
export async function erase(t: Backend, rows: Row[]) {
  await t.run(async (ctx) => {
    for (const { _id, table } of rows) {
      if (table === "_storage") await ctx.storage.delete(_id as Id<"_storage">);
      else if (!STREAMING_TABLES.includes(table)) await ctx.db.delete(_id as Id<"workspaces">);
    }
  });
  await runInStreaming(t, async (ctx) => {
    for (const { _id, table } of rows) {
      if (STREAMING_TABLES.includes(table)) await ctx.db.delete(_id as Id<"workspaces">);
    }
  });
}

/** One person's own rows, wherever they sit: their chats, and the files, text and summaries that go with those. */
function belongingsOf(rows: Rows, { userId }: Person): string[] {
  const written = [...rows.values()].filter((row) => isIn(PERSONAL_TABLES, row) && row.userId === userId);
  const named = JSON.stringify(written);
  const parts = [...rows.values()].filter((row) => {
    if (isIn(PERSONAL_TABLES, row) || isIn(WORKSPACE_TABLES, row)) return false;
    // A message names its file, and a summary names its chat.
    const isNamed = [row._id, row.streamId].some((id) => typeof id === "string" && named.includes(id));
    const text = JSON.stringify(row);
    return isNamed || written.some(({ _id }) => text.includes(_id));
  });
  return [...written, ...parts].map(({ _id }) => _id);
}

const isIn = (tables: readonly string[], { table }: Row) => tables.includes(table);

/** The ids of Acme's rows and people that a value holds. */
export function namedAtAcme({ acme, acmeIds }: World, value: unknown): string[] {
  const { owner, admin, member } = acme.side;
  const text = JSON.stringify(value ?? null);
  return [...acmeIds, owner.userId, admin.userId, member.userId].filter((id) => text.includes(id));
}

/** The same view with someone else, or another id, in place. */
export const viewAs = ({ side, seeded }: View, changes: Partial<Side>): View => ({ side: { ...side, ...changes }, seeded });

/** A chat belongs to whoever wrote it. So when someone who left Acme makes the calls, name them: theirs are not Acme's to them. */
export async function openWorld({ areas, planted }: Setup, leaver?: Person): Promise<World> {
  const t = createBackend(planted);
  // Shared with the whole workspace, the widest audience a chat can have, unless the test needs it private.
  const fill = async (ctx: MutationCtx, person: Omit<Side, "thread">, audience: "private" | "workspace" = "workspace") => {
    const side = { ...person, thread: await seedThread(ctx, person, audience) };
    const seeded: object[] = [];
    for (const area of areas) seeded.push(await area.seed(ctx, side));
    return { side, seeded };
  };

  const { acme, left } = await t.run(async (ctx) => {
    const side = await seedCompany(ctx, "Acme");
    const acme = await fill(ctx, side);
    const newSeat = await seat(ctx, side.workspaceId, LEFT_BETA, "admin");
    await fill(ctx, { ...side, tag: "acme-newcomer", me: LEFT_BETA, member: LEFT_BETA, memberSeat: newSeat });
    const left: View[] = [];
    for (const { caller, role } of LEFT_ACME) {
      const memberSeat = await seat(ctx, side.workspaceId, { ...caller, name: `${caller.name} at Acme` }, "admin", "removed");
      left.push(await fill(ctx, { ...side, tag: `acme-former-${role}`, me: caller, member: caller, memberSeat }));
    }
    return { acme, left };
  });
  const acmeIds = new Set((await allRows(t)).keys());

  const { beta, leftBehind, seats, platform, secondStays } = await t.run(async (ctx) => {
    const platform = await ctx.db.insert("workspaces", {
      name: "Roopairs", ownerUserId: platformAdmin.userId, createdAt: NOW, kind: "platform",
    });
    await seat(ctx, platform, platformAdmin, "owner");
    await mirrorEmail(ctx, platformAdmin);
    const side = await seedCompany(ctx, "Beta");
    const seats: Id<"memberships">[] = [];
    for (const { caller, role } of LEFT_ACME) {
      seats.push(await seat(ctx, side.workspaceId, caller, role));
      await mirrorEmail(ctx, { ...caller, name: undefined });
    }
    const beta = await fill(ctx, side);
    const memberSeat = await seat(ctx, side.workspaceId, LEFT_BETA, "admin", "removed");
    await mirrorEmail(ctx, LEFT_BETA);
    // Private, since Beta may go on reading what they shared with it.
    const leftBehind = await fill(
      ctx, { ...side, tag: "beta-former-admin", me: LEFT_BETA, member: LEFT_BETA, memberSeat }, "private",
    );
    // Both went back to Acme for a while, under another name, so their newest seat is not the one they hold.
    const secondStays: Id<"memberships">[] = [];
    for (const { caller } of LEFT_ACME) {
      const again = { ...caller, name: `${caller.name} back at Acme` };
      secondStays.push(await seat(ctx, acme.side.workspaceId, again, "admin", "removed"));
    }
    return { beta, leftBehind, seats, platform, secondStays };
  });
  for (const id of secondStays) acmeIds.add(id);
  const baseline = await allRows(t);
  for (const id of belongingsOf(baseline, LEFT_BETA)) acmeIds.add(id);
  if (leaver) for (const id of belongingsOf(baseline, leaver)) acmeIds.delete(id);

  return {
    t,
    acme,
    intruders: [
      ...(["owner", "admin", "member"] as const).map((role) => {
        const caller = beta.side[role];
        return { who: `Beta's ${role}`, caller, own: viewAs(beta, { me: caller }), target: acme };
      }),
      {
        who: "Beta's owner, on what a former colleague left behind",
        caller: beta.side.owner,
        own: viewAs(leftBehind, { me: beta.side.owner }),
        target: acme,
      },
      {
        who: "Beta's owner, on what a new colleague did at Acme",
        caller: beta.side.owner,
        own: beta,
        target: left[0]!,
      },
      {
        who: "a platform admin",
        caller: platformAdmin,
        own: viewAs(beta, { me: platformAdmin, workspaceId: platform }),
        target: acme,
      },
      ...LEFT_ACME.flatMap(({ who, caller }, index) => {
        const before = left[index]!;
        const now = { ...beta.side, me: caller, member: caller, memberSeat: seats[index]! };
        return [
          { who, caller, leftAcme: true, own: viewAs(beta, now), target: before },
          {
            who: `${who}, starting from what they did there`,
            caller,
            leftAcme: true,
            own: viewAs(before, { ...now, thread: before.side.thread }),
            target: acme,
          },
        ];
      }),
    ],
    acmeIds,
    baseline,
  };
}

export async function openWorlds(setup: Setup, leaver?: Person): Promise<{ world: World; withoutAcme: World }> {
  const world = await openWorld(setup, leaver);
  const withoutAcme = await openWorld(setup, leaver);
  if (JSON.stringify([...world.baseline]) !== JSON.stringify([...withoutAcme.baseline])) {
    throw new Error("The two worlds differ before Acme is erased, so comparing them proves nothing.");
  }
  await erase(withoutAcme.t, [...withoutAcme.acmeIds].map((id) => withoutAcme.baseline.get(id)!));
  withoutAcme.baseline = await allRows(withoutAcme.t);
  return { world, withoutAcme };
}
