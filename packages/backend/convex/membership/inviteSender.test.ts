/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* An invite stands on its sender's right to send it. Once they leave, or
   hold a lower role than the invite needs, the link seats nobody and the
   Team screen shows it as withdrawn. */

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
const person = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

type T = ReturnType<typeof setup>;
type Role = "owner" | "admin" | "member";

function setup() {
  return convexTest(schema, modules);
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code === undefined ? `UNCODED: ${(error as Error).message}` : String(data.code);
  }
  return undefined;
}

async function mirrorEmail(t: T, subject: string, email: string) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: true,
    deleted: false,
    eventAt: Date.now(),
  });
}

/** ann owns Acme HVAC, amy is a second owner, bob an admin, cat a member. */
async function seedAcme(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: now,
      kind: "company",
    });
    const seats: Record<string, Id<"memberships">> = {};
    const people: Array<[string, Role]> = [
      ["ann", "owner"],
      ["amy", "owner"],
      ["bob", "admin"],
      ["cat", "member"],
    ];
    for (const [userId, role] of people) {
      seats[userId] = await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { workspaceId, seats };
  });
}

async function invite(t: T, sender: string, role: Role) {
  const { inviteId, inviteUrl } = await t
    .withIdentity(person(sender))
    .mutation(api.membership.invites.create, { email: "dee@acme.test", role });
  return { inviteId, token: inviteUrl.split("/invite/")[1]! };
}

const accept = (t: T, token: string) =>
  t.withIdentity(person("dee")).mutation(api.membership.invites.accept, { token });

const seatOf = (t: T, userId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("memberships")
      .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "active"))
      .first(),
  );

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("an invite and its sender", () => {
  const endings: ReadonlyArray<{ sender: string; role: Role; becomes: Role | "removed" }> = [
    { sender: "bob", role: "member", becomes: "removed" },
    { sender: "bob", role: "member", becomes: "member" },
    { sender: "bob", role: "admin", becomes: "member" },
    { sender: "amy", role: "owner", becomes: "removed" },
    { sender: "amy", role: "owner", becomes: "admin" },
  ];

  for (const { sender, role, becomes } of endings) {
    test(`${role} invite ends when its sender is ${becomes === "removed" ? "removed" : `made ${becomes}`}`, async () => {
      const t = setup();
      const { seats } = await seedAcme(t);
      await mirrorEmail(t, "dee", "dee@acme.test");
      const { inviteId, token } = await invite(t, sender, role);
      const asAnn = t.withIdentity(person("ann"));
      const membershipId = seats[sender]!;
      if (becomes === "removed") await asAnn.mutation(api.membership.members.remove, { membershipId });
      else await asAnn.mutation(api.membership.members.setRole, { membershipId, role: becomes });

      expect(await code(accept(t, token))).toBe("INVITE_REVOKED");
      expect(await seatOf(t, "dee")).toBeNull();
      const rows = await asAnn.query(api.membership.invites.list, {});
      expect(rows.find((row) => row.inviteId === inviteId)?.status).toBe("revoked");
      expect(await t.query(api.membership.invites.preview, { token })).toMatchObject({ status: "revoked" });
    });
  }

  test("a role in another workspace doesn't keep the invite open", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "bob", "admin");
    await t.withIdentity(person("ann")).mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Bob's Repairs",
        ownerUserId: "bob",
        createdAt: now,
        kind: "company",
      });
      await ctx.db.insert("memberships", {
        workspaceId,
        userId: "bob",
        email: "bob@acme.test",
        role: "owner",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    });
    expect(await t.query(api.membership.invites.preview, { token })).toMatchObject({ status: "revoked" });
    expect(await code(accept(t, token))).toBe("INVITE_REVOKED");
    expect(await seatOf(t, "dee")).toBeNull();
  });

  test("an invite a lower role may still send keeps working", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const { token } = await invite(t, "amy", "member");
    await t
      .withIdentity(person("ann"))
      .mutation(api.membership.members.setRole, { membershipId: seats.amy!, role: "admin" });
    expect(await t.query(api.membership.invites.preview, { token })).toMatchObject({ status: "valid" });
    expect(await accept(t, token)).toEqual({ workspaceId, role: "member" });
  });

  test("an invite from a platform admin needs no seat in that workspace", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirrorEmail(t, "dee", "dee@acme.test");
    const requestId = await t.run((ctx) =>
      ctx.db.insert("accessRequests", {
        email: "dee@acme.test",
        name: "Dee",
        status: "pending",
        createdAt: Date.now(),
      }),
    );
    const { inviteUrl } = await t
      .withIdentity(person("user_david"))
      .mutation(api.membership.access.decideRequest, {
        requestId,
        decision: "approve",
        placement: { kind: "existing_workspace", workspaceId, role: "admin" },
      });
    const token = inviteUrl!.split("/invite/")[1]!;
    expect(await accept(t, token)).toEqual({ workspaceId, role: "admin" });
  });
});
