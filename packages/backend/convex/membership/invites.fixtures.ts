/// <reference types="vite/client" />
import { convexTest } from "convex-test";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* Shared by inviteEmail.test.ts and manageInvites.test.ts: a made-up company
   and the few steps every invite test starts with. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";

export const DAY_MS = 24 * 60 * 60 * 1000;
export type Role = "owner" | "admin" | "member";
export type T = ReturnType<typeof setup>;

export function setup() {
  return convexTest(schema, modules);
}

/** Signed in with Clerk's plain session token: no email or name claims. */
export const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

/** The code a refusal carries, or undefined when nothing was refused. */
export async function code(promise: Promise<unknown>): Promise<string | undefined> {
  return (await refusal(promise))?.code;
}

export async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; inviteId?: string } | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    if (typeof data?.code !== "string") throw error;
    return data as { code: string; message: string; inviteId?: string };
  }
  return undefined;
}

/** What Clerk's webhook stores about a person. */
export async function mirror(t: T, subject: string, email: string, name?: string, verified = true) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: verified,
    name,
    deleted: false,
    eventAt: Date.now(),
  });
}

export async function seedWorkspace(t: T, name: string, people: Array<[string, Role]>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt: now,
      kind: "company",
    });
    const seats: Record<string, Id<"memberships">> = {};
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

/** ann owns Acme HVAC, bob is an admin and cat a member. */
export const seedAcme = (t: T) =>
  seedWorkspace(t, "Acme HVAC", [
    ["ann", "owner"],
    ["bob", "admin"],
    ["cat", "member"],
  ]);

export async function invite(t: T, sender: string, email = "dee@acme.test", role: Role = "member") {
  const { inviteId, inviteUrl, expiresAt } = await as(t, sender).mutation(
    api.membership.invites.create,
    { email, role },
  );
  return { inviteId, expiresAt, token: tokenOf(inviteUrl) };
}

export const tokenOf = (url: string) => url.split("/invite/")[1]!;
export const preview = (t: T, token: string) => t.query(api.membership.invites.preview, { token });
export const listed = (t: T, viewer = "ann") => as(t, viewer).query(api.membership.invites.list, {});
export const accept = (t: T, subject: string, args: { token?: string; inviteId?: Id<"invites"> }) =>
  as(t, subject).mutation(api.membership.invites.accept, args);
