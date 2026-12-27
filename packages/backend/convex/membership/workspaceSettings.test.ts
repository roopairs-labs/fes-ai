/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import type { Role } from "./guard";

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";

const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code ? String(data.code) : `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

async function workspace(t: T, name: string, people: Record<string, Role>): Promise<Id<"workspaces">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: Object.keys(people)[0]!,
      createdAt: now,
      kind: "company",
    });
    for (const [userId, role] of Object.entries(people)) {
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return workspaceId;
  });
}

const nameOf = (t: T, id: Id<"workspaces">) => t.run(async (ctx) => (await ctx.db.get(id))?.name);
const rename = (t: T, who: string, expectedWorkspaceId: Id<"workspaces">, name: string) =>
  t.withIdentity(as(who)).mutation(api.membership.workspaceSettings.rename, { expectedWorkspaceId, name });

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("renaming a workspace", () => {
  test.each(["ann", "abe"])("%s, an owner or admin, renames it and everyone sees the new name", async (who) => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner", abe: "admin", mia: "member" });
    await rename(t, who, acme, "  Acme   Refrigeration ");
    expect(await nameOf(t, acme)).toBe("Acme Refrigeration");
    expect(await t.withIdentity(as("mia")).query(api.membership.access.me, {})).toMatchObject({
      member: { workspaceName: "Acme Refrigeration" },
    });
  });

  test("an open invite shows the new name", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner" });
    const { inviteUrl } = await t
      .withIdentity(as("ann"))
      .mutation(api.membership.invites.create, { email: "bob@acme.test", role: "member" });
    await rename(t, "ann", acme, "Acme Refrigeration");
    expect(
      await t.query(api.membership.invites.preview, { token: inviteUrl.split("/invite/")[1]! }),
    ).toMatchObject({ workspaceName: "Acme Refrigeration" });
  });

  test("the audit log says who renamed it and from what, and saving the same name adds nothing", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner", abe: "admin" });
    await rename(t, "ann", acme, "Acme Refrigeration");
    await rename(t, "abe", acme, "  Acme   Refrigeration ");
    await rename(t, "abe", acme, " Acme  Cooling ");
    const lines = await t.run((ctx) =>
      ctx.db
        .query("workspaceEvents")
        .withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", acme))
        .take(10),
    );
    expect(lines.map(({ actorUserId, event }) => ({ by: actorUserId, ...event }))).toEqual([
      { by: "ann", kind: "workspace_renamed", from: "Acme HVAC", to: "Acme Refrigeration" },
      { by: "abe", kind: "workspace_renamed", from: "Acme Refrigeration", to: "Acme Cooling" },
    ]);
  });

  test("members, strangers and signed-out callers can't", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner", mia: "member" });
    expect(await code(rename(t, "mia", acme, "Mine"))).toBe("FORBIDDEN");
    expect(await code(rename(t, "zed", acme, "Mine"))).toBe("NOT_A_MEMBER");
    expect(
      await code(
        t.mutation(api.membership.workspaceSettings.rename, { expectedWorkspaceId: acme, name: "Mine" }),
      ),
    ).toBe("NOT_SIGNED_IN");
    expect(await nameOf(t, acme)).toBe("Acme HVAC");
  });

  test("another workspace's id changes neither workspace", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner" });
    const other = await workspace(t, "Bistro Group", { ola: "owner" });
    expect(await code(rename(t, "ann", other, "Mine"))).toBe("WORKSPACE_CHANGED");
    expect([await nameOf(t, acme), await nameOf(t, other)]).toEqual(["Acme HVAC", "Bistro Group"]);
  });

  test("a platform admin without a seat is refused, and isn't given one", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner" });
    await t.mutation(internal.membership.emailVerification.recordClerkUser, {
      subject: "user_david",
      primaryEmail: "david@roopairs.test",
      primaryEmailVerified: true,
      deleted: false,
      eventAt: 1_000,
    });
    expect(await code(rename(t, "user_david", acme, "Mine"))).toBe("NOT_A_MEMBER");
    expect(
      await t.run((ctx) => ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", "user_david")).take(1)),
    ).toEqual([]);
  });

  test("a blank or very long name is refused, and 120 characters is fine", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme HVAC", { ann: "owner" });
    expect(await code(rename(t, "ann", acme, "   "))).toBe("INVALID_INPUT");
    expect(await code(rename(t, "ann", acme, "x".repeat(121)))).toBe("INVALID_INPUT");
    expect(await nameOf(t, acme)).toBe("Acme HVAC");
    await rename(t, "ann", acme, "x".repeat(120));
    expect(await nameOf(t, acme)).toBe("x".repeat(120));
  });
});
