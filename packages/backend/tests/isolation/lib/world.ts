import { afterEach, beforeEach, setDefaultTimeout, setSystemTime, spyOn } from "bun:test";

import type { Id } from "../../../convex/_generated/dataModel";
import type { MutationCtx } from "../../../convex/_generated/server";
import { createBackend, TABLES, type Backend, type FunctionFiles } from "./backend";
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
  thread: Id<"threads">;
};

/** A side as one person there knows it, and what each area seeded for it, in the order of the areas. */
export type View = { side: Side; seeded: object[] };

/** Someone outside Acme: the ids they hold where they sit, and the Acme ids they try. */
type Intruder = { who: string; caller: Person; own: View; target: View };

export type Row = Record<string, unknown> & { _id: string; table: string };
export type Rows = Map<string, Row>;

export type World = {
  t: Backend;
  acme: View;
  intruders: Intruder[];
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
  OPENROUTER_API_KEY: "placeholder-not-a-key",
  SITE_URL: "https://fes.test",
  FES_INVITE_EMAIL: "on",
  RESEND_API_KEY: "made-up",
  RESEND_FROM_EMAIL: "invites@fes.test",
};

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

async function seedCompany(ctx: MutationCtx, company: Side["company"]): Promise<Side> {
  const [owner, admin, member] = [person(company, "owner"), person(company, "admin"), person(company, "member")];
  const workspaceId = await ctx.db.insert("workspaces", {
    name: `${company} Refrigeration`, ownerUserId: owner.userId, createdAt: NOW, kind: "company",
  });
  const ownerSeat = await seat(ctx, workspaceId, owner, "owner");
  await seat(ctx, workspaceId, admin, "admin");
  const memberSeat = await seat(ctx, workspaceId, member, "member");
  for (const who of [owner, admin, member]) await mirrorEmail(ctx, who);
  const thread = await seedThread(ctx, workspaceId, owner);
  return { company, tag: company.toLowerCase(), workspaceId, owner, admin, member, ownerSeat, memberSeat, me: owner, thread };
}

/** Shared with the whole workspace, the widest audience a chat can have. */
async function seedThread(ctx: MutationCtx, workspaceId: Id<"workspaces">, { userId, name }: Person) {
  return await ctx.db.insert("threads", {
    userId, title: `Walk-in quote, ${name}`, workspaceId, audience: "workspace", createdAt: NOW, updatedAt: NOW,
  });
}

export async function allRows(t: Backend): Promise<Rows> {
  const rows = await t.run(async (ctx) => {
    const found: Row[] = [];
    for (const table of TABLES) {
      for (const row of await ctx.db.query(table).collect()) found.push({ ...row, table });
    }
    for (const row of await ctx.db.system.query("_scheduled_functions").collect()) {
      found.push({ ...row, table: "_scheduled_functions" });
    }
    return found;
  });
  return new Map(rows.map((row) => [row._id, row]));
}

/** The same view with someone else, or another id, in place. */
export const viewAs = ({ side, seeded }: View, changes: Partial<Side>): View => ({ side: { ...side, ...changes }, seeded });

export async function openWorld({ areas, planted }: Setup): Promise<World> {
  const t = createBackend(planted);
  const fill = async (ctx: MutationCtx, side: Side): Promise<View> => {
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
      const thread = await seedThread(ctx, side.workspaceId, caller);
      left.push(await fill(ctx, { ...side, tag: `acme-former-${role}`, me: caller, member: caller, memberSeat, thread }));
    }
    return { acme, left };
  });
  const acmeIds = new Set((await allRows(t)).keys());
  // A chat belongs to whoever wrote it, so theirs went with them.
  for (const { side } of left) acmeIds.delete(side.thread);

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
    const leftBehind = await fill(ctx, { ...side, tag: "beta-former-admin", me: LEFT_BETA, member: LEFT_BETA, memberSeat });
    // Both went back to Acme for a while, under another name, so their newest seat is not the one they hold.
    const secondStays: Id<"memberships">[] = [];
    for (const { caller } of LEFT_ACME) {
      const again = { ...caller, name: `${caller.name} back at Acme` };
      secondStays.push(await seat(ctx, acme.side.workspaceId, again, "admin", "removed"));
    }
    return { beta, leftBehind, seats, platform, secondStays };
  });
  for (const id of secondStays) acmeIds.add(id);

  return {
    t,
    acme,
    intruders: [
      ...(["owner", "admin", "member"] as const).map((role) => {
        const caller = beta.side[role];
        return { who: `Beta's ${role}`, caller, own: viewAs(beta, { me: caller }), target: acme };
      }),
      ...LEFT_ACME.map(({ who, caller }, index) => ({
        who,
        caller,
        own: viewAs(beta, { me: caller, member: caller, memberSeat: seats[index]! }),
        target: left[index]!,
      })),
      {
        who: "Beta's owner, on what a former colleague left behind",
        caller: beta.side.owner,
        own: viewAs(leftBehind, { me: beta.side.owner }),
        target: acme,
      },
      {
        who: "a platform admin",
        caller: platformAdmin,
        own: viewAs(beta, { me: platformAdmin, workspaceId: platform }),
        target: acme,
      },
    ],
    acmeIds,
    baseline: await allRows(t),
  };
}

export async function openWorlds(setup: Setup): Promise<{ world: World; withoutAcme: World }> {
  const world = await openWorld(setup);
  const withoutAcme = await openWorld(setup);
  if (JSON.stringify([...world.baseline]) !== JSON.stringify([...withoutAcme.baseline])) {
    throw new Error("The two worlds differ before Acme is erased, so comparing them proves nothing.");
  }
  await withoutAcme.t.run(async (ctx) => {
    for (const id of withoutAcme.acmeIds) await ctx.db.delete(id as Id<"workspaces">);
  });
  withoutAcme.baseline = await allRows(withoutAcme.t);
  return { world, withoutAcme };
}
