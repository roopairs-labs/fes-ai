/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { moduleKeyValidator } from "../workspaceModules/tables";

/* The shapes items 4 to 9 share (docs/fes/cloud/workspaces-shapes.md). Two
   promises: rows written before a shape grew keep reading and saving the
   same way, and the new shapes hold what their features store. */

const modules = import.meta.glob("/convex/**/*.ts");
const as = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
});
const page = { numItems: 25, cursor: null };

type T = ReturnType<typeof setup>;
const setup = () => convexTest(schema, modules);

/** Acme as the version before these shapes wrote it: no kind, no new field. */
async function seedAcme(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const acme = await ctx.db.insert("workspaces", { name: "Acme Kitchens", ownerUserId: "owner", createdAt: now });
    const seat = (userId: string, role: "owner" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId: acme, userId, email: `${userId}@acme.test`, role, status: "active", createdAt: now, updatedAt: now,
      });
    await seat("owner", "owner");
    return { acme, alice: await seat("alice", "member") };
  });
}

const chat = (t: T, title: string) =>
  t.run((ctx) => ctx.db.insert("threads", { userId: "owner", title, createdAt: 1, updatedAt: 1 }));

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "platform");
  vi.stubEnv("FES_OWNER_EMAILS", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("rows from before these shapes", () => {
  test("a workspace without a kind is a company, and a request without one still lists", async () => {
    const t = setup();
    await seedAcme(t);
    await t.run((ctx) =>
      ctx.db.insert("accessRequests", { email: "pat@new.test", name: "Pat", status: "pending", createdAt: 1 }));
    const admin = t.withIdentity(as("platform"));
    expect((await admin.query(api.membership.admin.listWorkspacesPage, { paginationOpts: page })).page)
      .toMatchObject([{ name: "Acme Kitchens", kind: "company" }]);
    expect(await admin.query(api.membership.access.listRequests, {})).toMatchObject([{ name: "Pat", status: "pending" }]);
  });

  test("module switches answer the same whether or not the row holds the newer ones", async () => {
    for (const newer of [{}, { agents: false, integrations: true }]) {
      const t = setup();
      const { acme, alice } = await seedAcme(t);
      const [access, sidebar] = await t.run(async (ctx) => [
        await ctx.db.insert("workspaceModules", {
          workspaceId: acme, userId: "alice", orders: true, requests: false, updatedBy: "owner", updatedAt: 1, ...newer,
        }),
        await ctx.db.insert("modulePreferences", {
          workspaceId: acme, userId: "alice", orders: false, requests: true, updatedAt: 1, ...newer,
        }),
      ] as const);
      const member = t.withIdentity(as("alice"));
      const newest = { agents: newer.agents ?? true, integrations: newer.integrations ?? true };
      expect(await member.query(api.workspaceModules.mine, {}))
        .toEqual({ workspaceId: acme, userId: "alice", role: "member", ...newest, orders: true, requests: false });
      expect(await member.query(api.modulePreferences.get, {})).toEqual({ ...newest, orders: false, requests: true });

      await t.withIdentity(as("owner")).mutation(api.workspaceModules.setMember, {
        expectedWorkspaceId: acme, expectedActorUserId: "owner", targetMembershipId: alice, targetUserId: "alice",
        module: "requests", enabled: true,
      });
      await member.mutation(api.modulePreferences.change, {
        expectedWorkspaceId: acme, expectedUserId: "alice", change: { kind: "toggle", module: "orders", visible: true },
      });
      const saved = await t.run(async (ctx) => [await ctx.db.get(access), await ctx.db.get(sidebar)]);
      expect(saved).toMatchObject([{ orders: true, requests: true, ...newer }, { orders: true, requests: true, ...newer }]);
    }
  });
});

describe("workspace kinds", () => {
  test("a brand and a personal workspace list as what they are", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("workspaces", { name: "Acme Grills", ownerUserId: "a", createdAt: 1, kind: "brand" });
      await ctx.db.insert("workspaces", { name: "Ines", ownerUserId: "b", createdAt: 1, kind: "personal", updatedAt: 2 });
    });
    const { page: rows } = await t.withIdentity(as("platform"))
      .query(api.membership.admin.listWorkspacesPage, { paginationOpts: page });
    expect(rows.map((row) => row.kind)).toEqual(["personal", "brand"]);
  });

  test("a request can ask for a company, a brand or a personal workspace, never the platform one", async () => {
    const t = setup();
    const ask = (workspaceKind: string) =>
      t.run((ctx) => ctx.db.insert("accessRequests", {
        email: "pat@new.test", name: "Pat", status: "pending", createdAt: 1, workspaceKind: workspaceKind as "company",
      }));
    for (const kind of ["company", "brand", "personal"]) await ask(kind);
    await expect(ask("platform")).rejects.toThrow();
  });
});

test("an invite can say which access request it answers, and is found by it", async () => {
  const t = setup();
  const { acme } = await seedAcme(t);
  await t.run(async (ctx) => {
    const request = await ctx.db.insert("accessRequests", {
      email: "pat@new.test", name: "Pat", userId: "pat", status: "invited", createdAt: 1,
    });
    const invite = {
      workspaceId: acme, email: "pat@new.test", role: "member" as const, tokenHash: "hash", invitedBy: "owner",
      expiresAt: 2, createdAt: 1,
    };
    await ctx.db.insert("invites", invite);
    const answer = await ctx.db.insert("invites", { ...invite, accessRequestId: request });
    const found = await ctx.db.query("invites")
      .withIndex("by_accessRequestId", (q) => q.eq("accessRequestId", request)).collect();
    expect(found.map((row) => row._id)).toEqual([answer]);
  });
});

test("every module key has a switch in both module tables", async () => {
  const t = setup();
  const { acme } = await seedAcme(t);
  // Orders and Requests are required columns, so an empty key list fails too.
  const off = Object.fromEntries(moduleKeyValidator.members.map(({ value }) => [value, false])) as {
    orders: boolean;
    requests: boolean;
  };
  expect(Object.keys(off)).toEqual(["orders", "requests", "agents", "integrations"]);
  await t.run(async (ctx) => {
    await ctx.db.insert("workspaceModules", { workspaceId: acme, userId: "alice", ...off, updatedBy: "owner", updatedAt: 1 });
    await ctx.db.insert("modulePreferences", { workspaceId: acme, userId: "alice", ...off, updatedAt: 1 });
  });
});

describe("people on a chat", () => {
  test("shared with me reads one person's live chats in one workspace, latest first", async () => {
    const t = setup();
    const { acme } = await seedAcme(t);
    const other = await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Beta Foods", ownerUserId: "gus", createdAt: 1, kind: "company" }));
    const share = async (title: string, workspaceId: Id<"workspaces">, userId: string, addedAt: number, active = true) => {
      const threadId = await chat(t, title);
      await t.run((ctx) =>
        ctx.db.insert("threadParticipants", { threadId, workspaceId, userId, active, addedBy: "owner", addedAt }));
      return threadId;
    };
    // Shared in another order than the rows were written, so only addedAt can sort them.
    const latest = await share("latest", acme, "alice", 3);
    const first = await share("first", acme, "alice", 1);
    await share("removed", acme, "alice", 4, false);
    await share("someone else's", acme, "bob", 5);
    await share("another workspace", other, "alice", 6);
    const mine = await t.run((ctx) =>
      ctx.db.query("threadParticipants")
        .withIndex("by_userId_and_workspaceId_and_active_and_addedAt", (q) =>
          q.eq("userId", "alice").eq("workspaceId", acme).eq("active", true))
        .order("desc").paginate(page));
    expect(mine.page.map((row) => row.threadId)).toEqual([latest, first]);
  });

  test("a guest invite is pending, accepted or revoked; expired is never stored", async () => {
    const t = setup();
    const threadId = await chat(t, "Walk-in cooler");
    const invite = (status: string) =>
      t.run((ctx) => ctx.db.insert("threadGuests", {
        threadId, email: "sam@vendor.test", tokenHash: "hash", status: status as "pending",
        invitedBy: "owner", createdAt: 1, expiresAt: 2,
      }));
    for (const status of ["pending", "accepted", "revoked"]) await invite(status);
    await expect(invite("expired")).rejects.toThrow();
  });
});

test("the admin read notice keeps one date per workspace and one answer per person", async () => {
  const t = setup();
  const { acme } = await seedAcme(t);
  await t.run(async (ctx) => {
    await ctx.db.insert("adminReadAnnouncements", { workspaceId: acme, announcedAt: 10, announcedBy: "platform" });
    await ctx.db.insert("adminReadNotices", { workspaceId: acme, userId: "alice", acknowledgedAt: 20 });
  });
  const [announced, alice, owner] = await t.run(async (ctx) => {
    const notice = (userId: string) =>
      ctx.db.query("adminReadNotices")
        .withIndex("by_workspaceId_and_userId", (q) => q.eq("workspaceId", acme).eq("userId", userId)).unique();
    return [
      await ctx.db.query("adminReadAnnouncements").withIndex("by_workspaceId", (q) => q.eq("workspaceId", acme)).unique(),
      await notice("alice"),
      await notice("owner"),
    ];
  });
  expect([announced?.announcedAt, alice?.acknowledgedAt, owner]).toEqual([10, 20, null]);
});
