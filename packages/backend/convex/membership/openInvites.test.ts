/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { MAX_OPEN_INVITES } from "./invites";

/* The Team screen lists every open invite, and a workspace can't have more
   open than the list shows. */

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
const person = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

const DAY_MS = 24 * 60 * 60 * 1000;

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code === undefined ? `UNCODED: ${(error as Error).message}` : String(data.code);
  }
  return undefined;
}

/** ann owns Acme HVAC, bob is an admin there. */
async function seedAcme(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: now,
      kind: "company",
    });
    const seat = (userId: string, role: "owner" | "admin") =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    await seat("ann", "owner");
    return { workspaceId, bob: await seat("bob", "admin") };
  });
}

type Ending = { acceptedAt?: number; acceptedBy?: string; revokedAt?: number; expiresAt?: number };

/** Rows straight into the table: `count` invites from this sender. */
async function addInvites(
  t: T,
  workspaceId: Id<"workspaces">,
  sender: string,
  count: number,
  ending: Ending = {},
) {
  await t.run(async (ctx) => {
    const now = Date.now();
    for (let n = 0; n < count; n++) {
      await ctx.db.insert("invites", {
        workspaceId,
        email: `${sender}-${n}@acme.test`,
        role: "member",
        tokenHash: `${sender}-${n}-${JSON.stringify(ending)}`,
        invitedBy: sender,
        expiresAt: now + 14 * DAY_MS,
        createdAt: now,
        ...ending,
      });
    }
  });
}

const invite = (t: T, sender: string, email: string) =>
  t.withIdentity(person(sender)).mutation(api.membership.invites.create, { email, role: "member" });
const listed = (t: T) => t.withIdentity(person("ann")).query(api.membership.invites.list, {});

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
});
afterEach(() => vi.unstubAllEnvs());

describe("open invites", () => {
  test("one stays listed however many used, withdrawn or expired ones follow", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const { inviteId } = await invite(t, "bob", "dee@acme.test");
    const now = Date.now();
    await addInvites(t, workspaceId, "bob", 250, { revokedAt: now });
    await addInvites(t, workspaceId, "bob", 250, { acceptedAt: now, acceptedBy: "eve" });
    await addInvites(t, workspaceId, "bob", 250, { expiresAt: now - 1 });
    const [first, ...rest] = await listed(t);
    expect(first).toMatchObject({ inviteId, status: "valid" });
    expect(new Set(rest.map((row) => row.status))).toEqual(new Set(["expired"]));
  });

  test("the newest comes first", async () => {
    const t = setup();
    await seedAcme(t);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const email of ["first@acme.test", "second@acme.test", "third@acme.test"]) {
        await invite(t, "ann", email);
        vi.setSystemTime(Date.now() + 60_000);
      }
      expect((await listed(t)).map((row) => row.email)).toEqual([
        "third@acme.test",
        "second@acme.test",
        "first@acme.test",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a full list refuses the next one until something is revoked", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await addInvites(t, workspaceId, "ann", MAX_OPEN_INVITES);
    expect(await code(invite(t, "bob", "dee@acme.test"))).toBe("TOO_MANY_INVITES");
    const rows = await listed(t);
    expect(rows).toHaveLength(MAX_OPEN_INVITES);

    await t
      .withIdentity(person("ann"))
      .mutation(api.membership.invites.revoke, { inviteId: rows[0]!.inviteId });
    expect(await code(invite(t, "bob", "dee@acme.test"))).toBeUndefined();
    expect(await listed(t)).toHaveLength(MAX_OPEN_INVITES);
  });

  test("invites from someone who left never fill the list for good", async () => {
    const t = setup();
    const { workspaceId, bob } = await seedAcme(t);
    await addInvites(t, workspaceId, "bob", MAX_OPEN_INVITES - 1);
    await addInvites(t, workspaceId, "ann", 1);
    await t.withIdentity(person("ann")).mutation(api.membership.members.remove, { membershipId: bob });

    expect(await code(invite(t, "ann", "dee@acme.test"))).toBeUndefined();
    const rows = await listed(t);
    expect(rows.map((row) => [row.email, row.status])).toEqual([
      ["dee@acme.test", "valid"],
      ["ann-0@acme.test", "valid"],
    ]);
  });

  test("another workspace's invites don't count and don't show", async () => {
    const t = setup();
    await seedAcme(t);
    const other = await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Beta Cooling", ownerUserId: "gus", createdAt: Date.now(), kind: "company" }),
    );
    await addInvites(t, other, "gus", MAX_OPEN_INVITES);
    expect(await listed(t)).toEqual([]);
    expect(await code(invite(t, "ann", "dee@acme.test"))).toBeUndefined();
  });
});
