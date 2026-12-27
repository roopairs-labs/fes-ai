/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { takeOffer } from "./invites.fixtures";

const modules = import.meta.glob("/convex/**/*.ts");
type T = ReturnType<typeof setup>;
const setup = () => convexTest(schema, modules);

const workspace = (t: T, name: string) =>
  t.run((ctx) => ctx.db.insert("workspaces", { name, ownerUserId: "ann", createdAt: 1, kind: "company" }));

const seat = (t: T, workspaceId: Id<"workspaces">, userId: string, name?: string, role: "owner" | "admin" | "member" = "member") =>
  t.run((ctx) => ctx.db.insert("memberships", {
    workspaceId, userId, email: `${userId}@acme.test`, name, role, status: "active", createdAt: 1, updatedAt: 1,
  }));

const mirror = (t: T, subject: string, name: string) =>
  t.run((ctx) => ctx.db.insert("clerkUsers", {
    subject, name, primaryEmail: `${subject}@acme.test`, primaryEmailVerified: true, eventAt: 1, updatedAt: 1,
  }));

const lines = (t: T, workspaceId: Id<"workspaces">) =>
  t.run((ctx) => ctx.db.query("workspaceEvents")
    .withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", workspaceId)).order("desc").take(10));

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("SITE_URL", "https://ai.fes.directory");
});
afterEach(() => vi.unstubAllEnvs());

describe("the workspace audit log", () => {
  test("joining, roles, modules, removing and leaving each add one line, in the order they happened", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await seat(t, acme, "ann", undefined, "owner");
    await seat(t, acme, "bob", undefined, "admin");
    const cy = await seat(t, acme, "cy");
    for (const [id, name] of [["ann", "Ann"], ["bob", "Bob"], ["cy", "Cy"], ["eve", "Eve"]] as const) await mirror(t, id, name);
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });
    const seatOf = async (userId: string) =>
      (await as("ann").query(api.membership.members.list, {})).find((row) => row.userId === userId)!.membershipId;

    const { inviteUrl } = await as("ann").mutation(api.membership.invites.create, { email: "eve@acme.test", role: "member" });
    const token = inviteUrl.split("/invite/")[1]!;
    await as("eve").mutation(api.membership.invites.accept, { token });
    const eve = await seatOf("eve");
    const orders = (enabled: boolean) => as("bob").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: acme, expectedActorUserId: "bob", targetMembershipId: eve, targetUserId: "eve", module: "orders", enabled,
    });
    await orders(false);
    await as("ann").mutation(api.membership.members.setRole, { membershipId: cy, role: "admin" });
    await as("ann").mutation(api.membership.members.remove, { membershipId: eve });
    await as("bob").mutation(api.membership.members.remove, { membershipId: await seatOf("bob") });

    const told = (await lines(t, acme)).reverse().map(({ actorName, event }) => ({ by: actorName, ...event }));
    expect(told).toEqual([
      { by: "Ann", kind: "invite_sent", email: "eve@acme.test", role: "member" },
      { by: "Eve", kind: "member_joined", userId: "eve", name: "Eve", role: "member" },
      { by: "Bob", kind: "module_switched", userId: "eve", name: "Eve", module: "orders", on: false },
      { by: "Ann", kind: "role_changed", userId: "cy", name: "Cy", from: "member", to: "admin" },
      { by: "Ann", kind: "member_removed", userId: "eve", name: "Eve", role: "member" },
      { by: "Bob", kind: "member_left", userId: "bob", name: "Bob", role: "admin" },
    ]);
  });

  test("an approved request says who approved it, not that they let themselves in", async () => {
    const t = setup();
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "pat");
    await mirror(t, "pat", "Pat");
    await mirror(t, "dee", "Dee");
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });
    await as("dee").mutation(api.membership.access.requestAccess, { name: "Dee", company: "Dee's Diner" });
    const [request] = await as("pat").query(api.membership.access.listRequests, { status: "pending" });
    const { workspaceId } = await as("pat").mutation(api.membership.access.decideRequest, {
      requestId: request!.requestId, decision: "approve",
    });
    await takeOffer(t, "dee");
    expect((await lines(t, workspaceId!)).reverse()).toMatchObject([
      { actorName: "Pat", event: { kind: "invite_sent", role: "owner" } },
      { actorName: "Dee", event: { kind: "member_joined", userId: "dee", name: "Dee", role: "owner" } },
    ]);
  });

  test("an invite adds a line when it is sent, sent again, given another role or cancelled, and only then", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await seat(t, acme, "ann", undefined, "owner");
    await seat(t, acme, "bob", undefined, "admin");
    for (const [id, name] of [["ann", "Ann"], ["bob", "Bob"]] as const) await mirror(t, id, name);
    const { create, resend, setRole, copyLink, revoke } = api.membership.invites;
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });

    const { inviteId } = await as("ann").mutation(create, { email: "Eve@Acme.test", role: "admin" });
    await as("bob").mutation(resend, { inviteId });
    await as("bob").mutation(copyLink, { inviteId });
    for (let i = 0; i < 2; i += 1) await as("ann").mutation(setRole, { inviteId, role: "member" });
    await expect(as("ann").mutation(create, { email: "eve@acme.test", role: "member" })).rejects.toThrow();
    for (let i = 0; i < 2; i += 1) await as("bob").mutation(revoke, { inviteId });

    const told = (await lines(t, acme)).reverse().map(({ actorName, event }) => ({ by: actorName, ...event }));
    expect(told).toEqual([
      { by: "Ann", kind: "invite_sent", email: "eve@acme.test", role: "admin" },
      { by: "Bob", kind: "invite_sent", email: "eve@acme.test", role: "admin" },
      { by: "Ann", kind: "invite_role_changed", email: "eve@acme.test", from: "admin", to: "member" },
      { by: "Bob", kind: "invite_cancelled", email: "eve@acme.test", role: "member" },
    ]);
  });

  test("an approval that sends an invite says who approved it", async () => {
    const t = setup();
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "pat");
    await mirror(t, "pat", "Pat");
    const requestId = await t.run((ctx) => ctx.db.insert("accessRequests", {
      email: "dee@diner.test", name: "Dee", company: "Dee's Diner", status: "pending", createdAt: 1,
    }));
    const { workspaceId } = await t.withIdentity({ subject: "pat", issuer: "https://test.fes.ai" })
      .mutation(api.membership.access.decideRequest, { requestId, decision: "approve" });
    expect(await lines(t, workspaceId!)).toMatchObject([
      { actorName: "Pat", event: { kind: "invite_sent", email: "dee@diner.test", role: "owner" } },
    ]);
  });

  test("an invite that raises a member's role says who sent it, not that they raised it themselves", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await seat(t, acme, "ann", undefined, "owner");
    await seat(t, acme, "cy");
    await mirror(t, "ann", "Ann");
    const cy = await mirror(t, "cy", "Cy");
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });
    const { inviteId } = await as("ann").mutation(api.membership.invites.create, { email: "cy.new@acme.test", role: "admin" });
    await t.run((ctx) => ctx.db.patch(cy, { primaryEmail: "cy.new@acme.test" }));
    for (let i = 0; i < 2; i += 1) await as("cy").mutation(api.membership.invites.accept, { inviteId });

    const told = (await lines(t, acme)).reverse().map(({ actorName, event }) => ({ by: actorName, ...event }));
    expect(told).toEqual([
      { by: "Ann", kind: "invite_sent", email: "cy.new@acme.test", role: "admin" },
      { by: "Ann", kind: "role_changed", userId: "cy", name: "Cy", from: "member", to: "admin" },
    ]);
  });

  test("a repeat that changes nothing and a refused change add no line", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    const ann = await seat(t, acme, "ann", undefined, "owner");
    await seat(t, acme, "bob", undefined, "admin");
    const cy = await seat(t, acme, "cy");
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });
    await as("ann").mutation(api.membership.members.setRole, { membershipId: cy, role: "member" });
    await as("bob").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: acme, expectedActorUserId: "bob", targetMembershipId: cy, targetUserId: "cy", module: "orders", enabled: true,
    });
    await expect(as("bob").mutation(api.membership.members.remove, { membershipId: ann })).rejects.toThrow();
    await expect(as("ann").mutation(api.membership.members.remove, { membershipId: ann })).rejects.toThrow();
    expect(await lines(t, acme)).toEqual([]);
  });

  test("someone who comes back adds a line too", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await seat(t, acme, "ann", undefined, "owner");
    const cy = await seat(t, acme, "cy", undefined, "admin");
    await mirror(t, "cy", "Cy");
    const as = (subject: string) => t.withIdentity({ subject, issuer: "https://test.fes.ai" });
    await as("ann").mutation(api.membership.members.remove, { membershipId: cy });
    const { inviteUrl } = await as("ann").mutation(api.membership.invites.create, { email: "cy@acme.test", role: "member" });
    await as("cy").mutation(api.membership.invites.accept, { token: inviteUrl.split("/invite/")[1]! });
    expect((await lines(t, acme)).reverse().map(({ event }) => event)).toEqual([
      { kind: "member_removed", userId: "cy", name: "Cy", role: "admin" },
      { kind: "invite_sent", email: "cy@acme.test", role: "member" },
      { kind: "member_joined", userId: "cy", name: "Cy", role: "member" },
    ]);
  });

  test("a line says who did what to whom, with the names they had then", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await mirror(t, "ann", "Ann Owner");
    const cy = await mirror(t, "cy", "Cy Member");
    const cySeat = await seat(t, acme, "cy");
    await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme, userId: "ann" },
      { kind: "role_changed", userId: "cy", from: "member", to: "admin" }));

    await t.run(async (ctx) => {
      await ctx.db.patch(cy, { name: "Cy Renamed" });
      await ctx.db.patch(cySeat, { status: "removed" });
    });
    expect(await lines(t, acme)).toMatchObject([{
      actorUserId: "ann",
      actorName: "Ann Owner",
      event: { kind: "role_changed", userId: "cy", name: "Cy Member", from: "member", to: "admin" },
    }]);
  });

  test("without a mirrored name it uses their seat in this workspace, never another one", async () => {
    const t = setup();
    const [acme, beta] = [await workspace(t, "Acme"), await workspace(t, "Beta")];
    await seat(t, beta, "bob", "Bob at Beta");
    await seat(t, acme, "bob");
    await seat(t, beta, "dee", "Dee at Beta");
    for (const userId of ["bob", "dee"]) {
      await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme, userId: "bob" },
        { kind: "module_switched", userId, module: "orders", on: false }));
    }
    const names = (await lines(t, acme)).map(({ event }) => ("name" in event ? event.name : undefined));
    expect(names).toEqual([undefined, "bob@acme.test"]);
  });

  test("someone with no name goes by the verified address they have now, as on the Team page", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    for (const [userId, primaryEmail, primaryEmailVerified] of [
      ["bob", "bob.new@acme.test", true],
      ["cy", "cy.new@acme.test", false],
    ] as const) {
      await seat(t, acme, userId);
      await t.run((ctx) => ctx.db.insert("clerkUsers", { subject: userId, primaryEmail, primaryEmailVerified, eventAt: 1, updatedAt: 1 }));
    }
    await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme, userId: "bob" },
      { kind: "module_switched", userId: "cy", module: "orders", on: false }));
    expect(await lines(t, acme)).toMatchObject([{ actorName: "bob.new@acme.test", event: { name: "cy@acme.test" } }]);
  });

  test("someone with no name who deletes their account goes by the last address they had", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await seat(t, acme, "cy");
    const { recordClerkUser } = internal.membership.emailVerification;
    await t.mutation(recordClerkUser, {
      subject: "cy", primaryEmail: "cy.new@acme.test", primaryEmailVerified: true, deleted: false, eventAt: 1,
    });
    await t.mutation(recordClerkUser, { subject: "cy", primaryEmail: null, primaryEmailVerified: false, deleted: true, eventAt: 2 });
    await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme }, { kind: "member_removed", userId: "cy", role: "member" }));
    expect((await lines(t, acme))[0]!.event).toMatchObject({ kind: "member_removed", name: "cy.new@acme.test" });
  });

  test("someone who came back goes by the seat they have now, and a seat with no address gives no name", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    const seats = [["cy", "cy.old@acme.test", 2], ["cy", "cy.new@acme.test", 4], ["cy", "cy.first@acme.test", 1], ["pat", "", 1]] as const;
    for (const [userId, email, updatedAt] of seats) {
      const id = await seat(t, acme, userId);
      await t.run((ctx) => ctx.db.patch(id, { email, updatedAt }));
    }
    await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme, userId: "pat" },
      { kind: "module_switched", userId: "cy", module: "orders", on: false }));
    const [line] = await lines(t, acme);
    expect(line!.event).toMatchObject({ name: "cy.new@acme.test" });
    expect(line).not.toHaveProperty("actorName");
  });

  test("a line FES AI wrote itself has no actor, and an invite names the address", async () => {
    const t = setup();
    const acme = await workspace(t, "Acme");
    await t.run((ctx) => recordWorkspaceEvent(ctx, { workspaceId: acme }, { kind: "invite_cancelled", email: "eve@acme.test", role: "member" }));
    const [line] = await lines(t, acme);
    expect(line!.event).toEqual({ kind: "invite_cancelled", email: "eve@acme.test", role: "member" });
    expect(line).not.toHaveProperty("actorUserId");
    expect(line).not.toHaveProperty("actorName");
  });
});
