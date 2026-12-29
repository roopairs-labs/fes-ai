/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { identifyCustomer } from "../autumn";
import schema from "../schema";
import { accessMode } from "./guard";
import { hashInviteToken, newInviteToken } from "./invites";
import { takeOffer } from "./invites.fixtures";

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
function person(subject: string, email: string, emailVerified?: boolean) {
  return {
    subject,
    issuer: ISSUER,
    tokenIdentifier: `${ISSUER}|${subject}`,
    email,
    ...(emailVerified === undefined ? {} : { emailVerified }),
    name: subject,
  };
}

const DAVID = person("user_david", "david@roopairs.com", true);
const ACME_OWNER = person("ann", "ann@acme.test", true);
const ACME_ADMIN = person("bob", "bob@acme.test", true);
const ACME_MEMBER = person("cat", "cat@acme.test", true);
const BETA_OWNER = person("gus", "gus@beta.test", true);
const STRANGER = person("zed", "zed@elsewhere.test", true);

type T = ReturnType<typeof setup>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object" && "code" in data) {
      return String((data as { code: unknown }).code);
    }
    return `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

function setup() {
  return convexTest(schema, modules);
}

/** Pretend the Clerk webhook already mirrored this user. */
async function confirmEmail(t: T, subject: string, email: string, verified = true) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email.trim().toLowerCase(),
    primaryEmailVerified: verified,
    deleted: false,
    eventAt: Date.now(),
  });
}

async function seedCompany(
  t: T,
  name: string,
  people: Array<[string, string, "owner" | "admin" | "member"]>,
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt: now,
      kind: "company",
    });
    const ids: Record<string, Id<"memberships">> = {};
    for (const [userId, email, role] of people) {
      ids[userId] = await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { workspaceId, ids };
  });
}

const seedAcme = (t: T) =>
  seedCompany(t, "Acme HVAC", [
    ["ann", "ann@acme.test", "owner"],
    ["bob", "bob@acme.test", "admin"],
    ["cat", "cat@acme.test", "member"],
  ]);
const seedBeta = (t: T) =>
  seedCompany(t, "Beta Refrigeration", [
    ["gus", "gus@beta.test", "owner"],
    ["hal", "hal@beta.test", "member"],
  ]);

const tokenOf = (url: string) => url.split("/invite/")[1]!;

/** An open invite to someone who already has a seat, as `create` once allowed. */
async function inviteFromBefore(
  t: T,
  invite: { workspaceId: Id<"workspaces">; email: string; role: "admin" | "member"; invitedBy: string },
): Promise<string> {
  const token = newInviteToken();
  const tokenHash = await hashInviteToken(token);
  const now = Date.now();
  await t.run((ctx) =>
    ctx.db.insert("invites", { ...invite, tokenHash, createdAt: now, expiresAt: now + 14 * 24 * 60 * 60 * 1000 }),
  );
  return token;
}

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", " user_david , user_other");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com, other@roopairs.com");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("access mode fails closed", () => {
  test.each([
    [undefined, "invite_only"],
    ["", "invite_only"],
    ["  ", "invite_only"],
    ["invite_only", "invite_only"],
    ["Public", "invite_only"],
    ["public ", "invite_only"],
    ["publik", "invite_only"],
    ["public", "public"],
  ] as const)("FES_ACCESS_MODE=%j means %s", (value, expected) => {
    if (value === undefined) vi.stubEnv("FES_ACCESS_MODE", undefined as unknown as string);
    else vi.stubEnv("FES_ACCESS_MODE", value);
    expect(accessMode()).toBe(expected);
  });

  test("unset mode rejects a signed-in non-member", async () => {
    vi.stubEnv("FES_ACCESS_MODE", undefined as unknown as string);
    const t = setup();
    expect(await code(t.withIdentity(STRANGER).query(api.threads.listForCurrentUser, {}))).toBe(
      "NOT_A_MEMBER",
    );
  });
});

describe("gate on existing functions", () => {
  test("invite_only: non-member rejected on threads list and sendUserMessage; signed out rejected", async () => {
    const t = setup();
    const asStranger = t.withIdentity(STRANGER);
    expect(await code(asStranger.query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    expect(await code(asStranger.mutation(api.messages.sendUserMessage, { content: "hi" }))).toBe(
      "NOT_A_MEMBER",
    );
    expect(await code(t.query(api.threads.listForCurrentUser, {}))).toBe("NOT_SIGNED_IN");
  });

  test("invite_only: active member passes, removed member is rejected", async () => {
    const t = setup();
    const { ids } = await seedAcme(t);
    expect(await t.withIdentity(ACME_MEMBER).query(api.threads.listForCurrentUser, {})).toEqual([]);
    await t.withIdentity(ACME_MEMBER).mutation(api.membership.members.remove, { membershipId: ids.cat! });
    expect(await code(t.withIdentity(ACME_MEMBER).query(api.threads.listForCurrentUser, {}))).toBe(
      "NOT_A_MEMBER",
    );
  });

  test("public mode: non-members keep working", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const asStranger = t.withIdentity(STRANGER);
    expect(await asStranger.query(api.threads.listForCurrentUser, {})).toEqual([]);
    const sendError = await code(asStranger.mutation(api.messages.sendUserMessage, { content: "hi" }));
    expect(sendError).not.toBe("NOT_A_MEMBER");
    expect(sendError).not.toBe("NOT_SIGNED_IN");
  });

  test("HTTP stream: non-member gets 403 before any work, signed out 401", async () => {
    const t = setup();
    const res = await t.withIdentity(STRANGER).fetch("/assistant-stream", { method: "POST", body: "{}" });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("NOT_A_MEMBER");
    const anon = await t.fetch("/locked-stream", { method: "POST", body: "{}" });
    expect(anon.status).toBe(401);
    const preflight = await t.fetch("/assistant-stream", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
  }, 30_000);

  test("Autumn billing treats a non-member as anonymous in invite_only", async () => {
    vi.stubEnv("FES_WORKSPACE_BILLING", "on");
    const t = setup();
    await seedAcme(t);
    const asStranger = t.withIdentity(STRANGER);
    const asMember = t.withIdentity(ACME_MEMBER);
    // identifyCustomer is what the Autumn client API calls first.
    const fakeCtx = (who: typeof STRANGER) => ({
      auth: { getUserIdentity: async () => who },
      runQuery: (ref: Parameters<T["query"]>[0], args: Record<string, unknown>) => (who === STRANGER ? asStranger : asMember).query(
        ref,
        args as never,
      ),
      runMutation: async () => null,
    });
    expect(await identifyCustomer(fakeCtx(STRANGER) as never)).toBeNull();
    const workspace = await t.query(internal.billing.workspace.current, { userId: ACME_MEMBER.subject });
    expect(await identifyCustomer(fakeCtx(ACME_MEMBER) as never)).toMatchObject({ customerId: `workspace_${workspace!.workspaceId}` });
  });
});

describe("share links", () => {
  async function seedShared(t: T) {
    await t.run(async (ctx) => {
      const now = Date.now();
      const shared = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Shared one",
        createdAt: now,
        updatedAt: now,
        shareId: "share-abc",
      });
      const priv = await ctx.db.insert("threads", { userId: "ann", title: "Private", createdAt: now, updatedAt: now });
      await ctx.db.insert("messages", { threadId: shared, userId: "ann", role: "user", content: "visible text", createdAt: now, updatedAt: now });
      await ctx.db.insert("messages", { threadId: priv, userId: "ann", role: "user", content: "secret text", createdAt: now, updatedAt: now });
    });
  }

  test("invite_only: signed out and non-members are refused; a member of any workspace can read", async () => {
    const t = setup();
    await seedShared(t);
    await seedBeta(t);
    expect(await code(t.query(api.threads.getSharedThread, { shareId: "share-abc" }))).toBe("NOT_SIGNED_IN");
    expect(await code(t.withIdentity(STRANGER).query(api.threads.getSharedThread, { shareId: "share-abc" }))).toBe("NOT_A_MEMBER");
    expect(await code(t.query(api.documents.getSharedDocument, { shortId: "x" }))).toBe("NOT_SIGNED_IN");
    expect(await code(t.query(api.html.getSharedArtifact, { shortId: "x" }))).toBe("NOT_SIGNED_IN");
    const json = JSON.stringify(await t.withIdentity(BETA_OWNER).query(api.threads.getSharedThread, { shareId: "share-abc" }));
    expect(json).toContain("visible text");
    expect(json).not.toContain("secret text");
  });

  test("public mode: open to anyone, and only the shared thread is exposed", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    await seedShared(t);
    const json = JSON.stringify(await t.query(api.threads.getSharedThread, { shareId: "share-abc" }));
    expect(json).toContain("visible text");
    expect(json).not.toContain("secret text");
    expect(json).not.toContain("Private");
    expect(await t.query(api.threads.getSharedThread, { shareId: "nope" })).toBeNull();
    expect(await t.query(api.documents.getSharedDocument, { shortId: "nope" })).toBeNull();
    expect(await t.query(api.html.getSharedArtifact, { shortId: "nope" })).toBeNull();
  });
});

describe("me", () => {
  test("signed out, non-member, member", async () => {
    const t = setup();
    expect(await t.query(api.membership.access.me, {})).toEqual({
      signedIn: false,
      mode: "invite_only",
      platformAdmin: false,
      member: null,
      endedSeat: null,
      pendingRequest: null,
      email: null,
      invites: [],
    });
    const stranger = await t.withIdentity(STRANGER).query(api.membership.access.me, {});
    expect(stranger).toMatchObject({ signedIn: true, member: null, platformAdmin: false });
    const { workspaceId } = await seedAcme(t);
    expect((await t.withIdentity(ACME_ADMIN).query(api.membership.access.me, {})).member).toEqual({
      workspaceId,
      workspaceName: "Acme HVAC",
      role: "admin",
      email: "bob@acme.test",
    });
  });
});

describe("platform admin", () => {
  test("pinned by subject, bootstraps on first mutation with no webhook data, idempotent", async () => {
    const t = setup();
    const me = await t.withIdentity(DAVID).query(api.membership.access.me, {});
    expect(me.platformAdmin).toBe(true);
    expect(me.member).toMatchObject({ role: "owner", workspaceId: null });
    await t.withIdentity(DAVID).query(api.threads.listForCurrentUser, {});
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    await t.mutation(internal.membership.members.bootstrapOwner, { userId: "user_david", email: "david@roopairs.com" });
    const rows = await t.run(async (ctx) => ({
      workspaces: await ctx.db.query("workspaces").collect(),
      memberships: await ctx.db.query("memberships").collect(),
      clerkUsers: await ctx.db.query("clerkUsers").collect(),
    }));
    expect(rows.clerkUsers).toHaveLength(0);
    expect(rows.workspaces).toEqual([expect.objectContaining({ name: "Roopairs", kind: "platform" })]);
    expect(rows.memberships).toEqual([
      expect.objectContaining({ userId: "user_david", role: "owner", status: "active" }),
    ]);
  });

  test("an owner-list email on another subject is never a platform admin, verified or not", async () => {
    const t = setup();
    for (const flag of [undefined, false, true]) {
      const imposter = person(`imp-${String(flag)}`, " DAVID@roopairs.com ", flag);
      const me = await t.withIdentity(imposter).query(api.membership.access.me, {});
      expect(me.platformAdmin).toBe(false);
      expect(me.member).toBeNull();
      expect(await code(t.withIdentity(imposter).query(api.membership.access.listRequests, {}))).toBe("FORBIDDEN");
    }
    expect(
      await code(t.mutation(internal.membership.members.bootstrapOwner, { userId: "imp", email: "david@roopairs.com" })),
    ).toBe("FORBIDDEN");
  });

  test("a company workspace named Roopairs never captures a platform admin", async () => {
    const t = setup();
    const decoyId = await t.run(async (ctx) =>
      ctx.db.insert("workspaces", { name: "Roopairs", ownerUserId: "mallory", createdAt: Date.now() }),
    );
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    const me = await t.withIdentity(DAVID).query(api.membership.access.me, {});
    expect(me.member?.workspaceId).not.toBe(decoyId);
    const decoySeats = await t.run(async (ctx) =>
      ctx.db.query("memberships").withIndex("by_workspace", (q) => q.eq("workspaceId", decoyId)).collect(),
    );
    expect(decoySeats).toHaveLength(0);
  });

  test("removing the subject from the list ends admin powers at once; the seat stays an owner seat", async () => {
    const t = setup();
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_other");
    const me = await t.withIdentity(DAVID).query(api.membership.access.me, {});
    expect(me.platformAdmin).toBe(false);
    expect(me.member).toMatchObject({ role: "owner", workspaceName: "Roopairs" });
    expect(await code(t.withIdentity(DAVID).query(api.membership.access.listRequests, {}))).toBe("FORBIDDEN");
    expect(await code(t.withIdentity(DAVID).query(api.membership.admin.listWorkspaces, {}))).toBe("FORBIDDEN");
  });

  test("listWorkspaces is platform admin only", async () => {
    const t = setup();
    await seedAcme(t);
    expect(await code(t.withIdentity(ACME_OWNER).query(api.membership.admin.listWorkspaces, {}))).toBe("FORBIDDEN");
    expect(await t.withIdentity(DAVID).query(api.membership.admin.listWorkspaces, {})).toEqual([
      expect.objectContaining({ name: "Acme HVAC", ownerEmail: "ann@acme.test", memberCount: 3 }),
    ]);
  });
});

describe("access requests", () => {
  test("request, list, approve into a new workspace grants access", async () => {
    const t = setup();
    await confirmEmail(t, "zed", "zed@elsewhere.test");
    const asStranger = t.withIdentity(STRANGER);
    const { requestId } = await asStranger.mutation(api.membership.access.requestAccess, {
      name: "Zed",
      company: "Elsewhere Mechanical",
      role: "Service Manager",
    });
    const again = await asStranger.mutation(api.membership.access.requestAccess, { name: "Zed" });
    expect(again.requestId).toBe(requestId);
    expect((await asStranger.query(api.membership.access.me, {})).pendingRequest).toMatchObject({ status: "pending" });
    await seedAcme(t);
    expect(await code(t.withIdentity(ACME_OWNER).query(api.membership.access.listRequests, {}))).toBe("FORBIDDEN");
    expect(
      await code(t.withIdentity(ACME_OWNER).mutation(api.membership.access.decideRequest, { requestId, decision: "approve" })),
    ).toBe("FORBIDDEN");
    const list = await t.withIdentity(DAVID).query(api.membership.access.listRequests, { status: "pending" });
    expect(list).toEqual([expect.objectContaining({ email: "zed@elsewhere.test", company: "Elsewhere Mechanical" })]);
    expect(await code(asStranger.query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "new_workspace", name: "Elsewhere Mechanical" },
    });
    expect(await code(asStranger.query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    await takeOffer(t, "zed");
    expect(await asStranger.query(api.threads.listForCurrentUser, {})).toEqual([]);
    expect((await asStranger.query(api.membership.access.me, {})).member).toMatchObject({
      workspaceName: "Elsewhere Mechanical",
      role: "owner",
    });
    expect(
      await code(t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, { requestId, decision: "deny" })),
    ).toBe("ALREADY_DECIDED");
  });

  test.each(["unverified", "deleted"])("a %s primary identity cannot be approved", async (change) => {
    const t = setup();
    await confirmEmail(t, "zed", "zed@elsewhere.test");
    const { requestId } = await t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "Zed" });
    await t.mutation(internal.membership.emailVerification.recordClerkUser, {
      subject: "zed",
      primaryEmail: "zed@elsewhere.test",
      primaryEmailVerified: change !== "unverified",
      deleted: change === "deleted",
      eventAt: Date.now() + 1,
    });
    const admin = t.withIdentity(DAVID);
    expect(await code(admin.mutation(api.membership.access.decideRequest, { requestId, decision: "approve" })))
      .toBe("EMAIL_NOT_CONFIRMED");
    expect(await admin.query(api.membership.admin.listWorkspaces, {})).toHaveLength(0);
    expect((await admin.mutation(api.membership.access.decideRequest, { requestId, decision: "deny" })).status).toBe("denied");
  });

  test("approve into an existing workspace; deny gives no access", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const dee = person("dee", "dee@acme.test");
    const eve = person("eve", "eve@nowhere.test");
    await confirmEmail(t, "dee", "dee@acme.test");
    await confirmEmail(t, "eve", "eve@nowhere.test");
    const { requestId } = await t.withIdentity(dee).mutation(api.membership.access.requestAccess, { name: "Dee" });
    const { requestId: evesId } = await t.withIdentity(eve).mutation(api.membership.access.requestAccess, { name: "Eve" });
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "existing_workspace", workspaceId, role: "member" },
    });
    await takeOffer(t, "dee");
    expect((await t.withIdentity(dee).query(api.membership.access.me, {})).member).toMatchObject({ workspaceId, role: "member" });
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, { requestId: evesId, decision: "deny" });
    expect(await code(t.withIdentity(eve).query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    expect((await t.withIdentity(eve).query(api.membership.access.me, {})).pendingRequest).toMatchObject({ status: "denied" });
  });

  test("email must be confirmed through the Clerk mirror; caps and daily limit", async () => {
    const t = setup();
    expect(await code(t.mutation(api.membership.access.requestAccess, { name: "Anon" }))).toBe("NOT_SIGNED_IN");
    // No mirror row yet: fail closed.
    expect(await code(t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "Zed" }))).toBe(
      "EMAIL_NOT_CONFIRMED",
    );
    await confirmEmail(t, "zed", "zed@elsewhere.test");
    expect(
      await code(t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "x".repeat(201) })),
    ).toBe("INVALID_INPUT");
    for (let i = 0; i < 3; i++) {
      const { requestId } = await t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: `Zed ${i}` });
      await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, { requestId, decision: "deny" });
    }
    expect(await code(t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "Zed 4" }))).toBe(
      "RATE_LIMITED",
    );
  });

  test("members and platform admins cannot request; platform-admin emails cannot be placed", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await confirmEmail(t, "cat", "cat@acme.test");
    expect(await code(t.withIdentity(ACME_MEMBER).mutation(api.membership.access.requestAccess, { name: "Cat" }))).toBe(
      "ALREADY_A_MEMBER",
    );
    const requestId = await t.run(async (ctx) =>
      ctx.db.insert("accessRequests", { email: "other@roopairs.com", name: "Other", userId: "x1", status: "pending", createdAt: Date.now() }),
    );
    for (const placement of [
      { kind: "new_workspace" as const, name: "Sneaky" },
      { kind: "existing_workspace" as const, workspaceId, role: "admin" as const },
    ]) {
      expect(
        await code(t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, { requestId, decision: "approve", placement })),
      ).toBe("PLATFORM_ADMIN_EMAIL");
    }
    const catAgain = await t.run(async (ctx) =>
      ctx.db.insert("accessRequests", { email: "cat@acme.test", name: "Cat", userId: "cat", status: "pending", createdAt: Date.now() }),
    );
    expect(
      await code(
        t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
          requestId: catAgain,
          decision: "approve",
          placement: { kind: "new_workspace", name: "Second Co" },
        }),
      ),
    ).toBe("ALREADY_A_MEMBER");
  });
});

describe("invites", () => {
  test("create, preview, accept, idempotent, one-time; only the hash is stored", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const { inviteUrl } = await t
      .withIdentity(ACME_ADMIN)
      .mutation(api.membership.invites.create, { email: " Dee@Acme.test ", role: "member" });
    expect(inviteUrl.startsWith("https://beta.fes.test/invite/")).toBe(true);
    const token = tokenOf(inviteUrl);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(await t.run(async (ctx) => ctx.db.query("invites").collect()))).not.toContain(token);
    expect(await t.query(api.membership.invites.preview, { token })).toEqual({
      workspaceName: "Acme HVAC",
      inviterName: null,
      email: "dee@acme.test",
      role: "member",
      status: "valid",
      emailProven: false,
      viewer: "signed_out",
    });
    const dee = person("dee", "DEE@acme.test ");
    await confirmEmail(t, "dee", "dee@acme.test");
    expect((await t.withIdentity(dee).mutation(api.membership.invites.accept, { token })).workspaceId).toBe(workspaceId);
    await t.withIdentity(dee).mutation(api.membership.invites.accept, { token });
    expect(await t.query(api.membership.invites.preview, { token })).toMatchObject({ status: "used", email: "d**@acme.test" });
    await confirmEmail(t, "dee2", "dee@acme.test");
    expect(await code(t.withIdentity(person("dee2", "dee@acme.test")).mutation(api.membership.invites.accept, { token }))).toBe(
      "INVITE_USED",
    );
    const emails = (await t.withIdentity(dee).query(api.membership.members.list, {})).map((m) => m.email).sort();
    expect(emails).toEqual(["ann@acme.test", "bob@acme.test", "cat@acme.test", "dee@acme.test"]);
  });

  test("rejects wrong email, unconfirmed email, expired, revoked, unknown", async () => {
    const t = setup();
    await seedAcme(t);
    const asAdmin = t.withIdentity(ACME_ADMIN);
    const token = tokenOf((await asAdmin.mutation(api.membership.invites.create, { email: "dee@acme.test", role: "member" })).inviteUrl);
    await confirmEmail(t, "zed", "zed@elsewhere.test");
    expect(await code(t.withIdentity(STRANGER).mutation(api.membership.invites.accept, { token }))).toBe("INVITE_EMAIL_MISMATCH");
    const dee = person("dee", "dee@acme.test");
    expect(await code(t.withIdentity(dee).mutation(api.membership.invites.accept, { token }))).toBe("EMAIL_NOT_CONFIRMED");
    await confirmEmail(t, "dee", "dee@acme.test", false);
    expect(await code(t.withIdentity(dee).mutation(api.membership.invites.accept, { token }))).toBe("EMAIL_NOT_CONFIRMED");
    expect(await code(t.mutation(api.membership.invites.accept, { token }))).toBe("NOT_SIGNED_IN");

    const [first] = await asAdmin.query(api.membership.invites.list, {});
    await asAdmin.mutation(api.membership.invites.revoke, { inviteId: first!.inviteId });
    expect((await t.query(api.membership.invites.preview, { token }))?.status).toBe("revoked");
    await confirmEmail(t, "dee", "dee@acme.test");
    expect(await code(t.withIdentity(dee).mutation(api.membership.invites.accept, { token }))).toBe("INVITE_REVOKED");

    const token2 = tokenOf((await asAdmin.mutation(api.membership.invites.create, { email: "dee@acme.test", role: "member" })).inviteUrl);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("invites").collect()).find((r) => !r.revokedAt)!;
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect((await t.query(api.membership.invites.preview, { token: token2 }))?.status).toBe("expired");
    expect(await code(t.withIdentity(dee).mutation(api.membership.invites.accept, { token: token2 }))).toBe("INVITE_EXPIRED");
    expect(await t.query(api.membership.invites.preview, { token: "x".repeat(43) })).toBeNull();
  });

  test("role rules, platform-admin emails refused, one seat per user", async () => {
    const t = setup();
    await seedAcme(t);
    await seedBeta(t);
    expect(await code(t.withIdentity(ACME_MEMBER).mutation(api.membership.invites.create, { email: "a@b.test", role: "member" }))).toBe(
      "FORBIDDEN",
    );
    expect(await code(t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.create, { email: "a@b.test", role: "owner" }))).toBe(
      "FORBIDDEN",
    );
    await t.withIdentity(ACME_OWNER).mutation(api.membership.invites.create, { email: "a@b.test", role: "owner" });
    for (const email of ["david@roopairs.com", "  DAVID@Roopairs.com ", "other@roopairs.com"]) {
      expect(await code(t.withIdentity(ACME_OWNER).mutation(api.membership.invites.create, { email, role: "member" }))).toBe(
        "PLATFORM_ADMIN_EMAIL",
      );
    }
    const { inviteUrl } = await t.withIdentity(BETA_OWNER).mutation(api.membership.invites.create, { email: "cat@acme.test", role: "member" });
    await confirmEmail(t, "cat", "cat@acme.test");
    expect(await code(t.withIdentity(ACME_MEMBER).mutation(api.membership.invites.accept, { token: tokenOf(inviteUrl) }))).toBe(
      "ALREADY_IN_WORKSPACE",
    );
  });

  test("removal then reinvite reuses the same subject's seat; never two active seats", async () => {
    const t = setup();
    const { ids, workspaceId } = await seedAcme(t);
    await t.withIdentity(ACME_ADMIN).mutation(api.membership.members.remove, { membershipId: ids.cat! });
    const { inviteUrl } = await t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.create, { email: "cat@acme.test", role: "member" });
    await confirmEmail(t, "cat", "cat@acme.test");
    await t.withIdentity(ACME_MEMBER).mutation(api.membership.invites.accept, { token: tokenOf(inviteUrl) });
    const seats = await t.run(async (ctx) =>
      (await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", "cat")).collect()),
    );
    expect(seats).toHaveLength(1);
    expect(seats[0]).toMatchObject({ _id: ids.cat, status: "active", workspaceId });
  });

  test("same email, different subject is a new person: no rebinding", async () => {
    const t = setup();
    const { ids, workspaceId } = await seedAcme(t);
    // Cat deletes her Clerk account and signs up again with the same address.
    const newCat = person("cat_v2", "cat@acme.test");
    await confirmEmail(t, "cat_v2", "cat@acme.test");
    expect((await t.withIdentity(newCat).query(api.membership.access.me, {})).member).toBeNull();
    expect(await code(t.withIdentity(newCat).query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    // While the old seat is active, an invite for the same email can't create a second one.
    expect(await code(t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.create, { email: "cat@acme.test", role: "member" }))).toBe(
      "ALREADY_A_MEMBER",
    );
    const token = await inviteFromBefore(t, { workspaceId, email: "cat@acme.test", role: "member", invitedBy: "bob" });
    expect(await code(t.withIdentity(newCat).mutation(api.membership.invites.accept, { token }))).toBe("EMAIL_SEAT_TAKEN");
    // After the old seat is removed, a fresh invite seats the new subject in a new row.
    await t.withIdentity(ACME_ADMIN).mutation(api.membership.members.remove, { membershipId: ids.cat! });
    const second = await t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.create, { email: "cat@acme.test", role: "member" });
    await t.withIdentity(newCat).mutation(api.membership.invites.accept, { token: tokenOf(second.inviteUrl) });
    const rows = await t.run(async (ctx) => ctx.db.query("memberships").collect());
    const cats = rows.filter((r) => r.email === "cat@acme.test");
    expect(cats.map((r) => [r.userId, r.status]).sort()).toEqual([
      ["cat", "removed"],
      ["cat_v2", "active"],
    ]);
  });
});

describe("members", () => {
  test("admin cannot demote or remove an owner; owner can change roles", async () => {
    const t = setup();
    const { ids } = await seedAcme(t);
    const asAdmin = t.withIdentity(ACME_ADMIN);
    expect(await code(asAdmin.mutation(api.membership.members.setRole, { membershipId: ids.ann!, role: "member" }))).toBe("FORBIDDEN");
    expect(await code(asAdmin.mutation(api.membership.members.remove, { membershipId: ids.ann! }))).toBe("FORBIDDEN");
    expect(await code(asAdmin.mutation(api.membership.members.setRole, { membershipId: ids.cat!, role: "owner" }))).toBe("FORBIDDEN");
    await asAdmin.mutation(api.membership.members.setRole, { membershipId: ids.cat!, role: "admin" });
    await t.withIdentity(ACME_OWNER).mutation(api.membership.members.setRole, { membershipId: ids.bob!, role: "member" });
    expect(await code(t.withIdentity(ACME_MEMBER).mutation(api.membership.members.remove, { membershipId: ids.bob! }))).toBeUndefined();
  });

  test("last owner cannot be removed or demoted; members can leave", async () => {
    const t = setup();
    const { ids } = await seedAcme(t);
    const asOwner = t.withIdentity(ACME_OWNER);
    expect(await code(asOwner.mutation(api.membership.members.remove, { membershipId: ids.ann! }))).toBe("LAST_OWNER");
    expect(await code(asOwner.mutation(api.membership.members.setRole, { membershipId: ids.ann!, role: "admin" }))).toBe("LAST_OWNER");
    expect(await code(t.withIdentity(ACME_MEMBER).mutation(api.membership.members.remove, { membershipId: ids.bob! }))).toBe("FORBIDDEN");
    await t.withIdentity(ACME_MEMBER).mutation(api.membership.members.remove, { membershipId: ids.cat! });
    await asOwner.mutation(api.membership.members.setRole, { membershipId: ids.bob!, role: "owner" });
    await asOwner.mutation(api.membership.members.setRole, { membershipId: ids.ann!, role: "member" });
  });

  test("two companies: no cross-tenant reads or writes on membership endpoints", async () => {
    const t = setup();
    const acme = await seedAcme(t);
    const beta = await seedBeta(t);
    const asBeta = t.withIdentity(BETA_OWNER);
    const betaList = await asBeta.query(api.membership.members.list, {});
    expect(betaList.map((m) => m.email).sort()).toEqual(["gus@beta.test", "hal@beta.test"]);
    expect(await code(asBeta.mutation(api.membership.members.setRole, { membershipId: acme.ids.cat!, role: "admin" }))).toBe("NOT_FOUND");
    expect(await code(asBeta.mutation(api.membership.members.remove, { membershipId: acme.ids.ann! }))).toBe("NOT_FOUND");
    await t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.create, { email: "new@acme.test", role: "member" });
    expect(await asBeta.query(api.membership.invites.list, {})).toEqual([]);
    const [acmeInvite] = await t.withIdentity(ACME_ADMIN).query(api.membership.invites.list, {});
    expect(await code(asBeta.mutation(api.membership.invites.revoke, { inviteId: acmeInvite!.inviteId }))).toBe("NOT_FOUND");
    expect(beta.workspaceId).not.toBe(acme.workspaceId);
  });

  test("personal chats stay personal inside one workspace", async () => {
    const t = setup();
    await seedAcme(t);
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("threads", { userId: "ann", title: "Ann private", createdAt: now, updatedAt: now });
    });
    expect(await t.withIdentity(ACME_MEMBER).query(api.threads.listForCurrentUser, {})).toEqual([]);
    expect((await t.withIdentity(ACME_OWNER).query(api.threads.listForCurrentUser, {})).map((x: { title: string }) => x.title)).toEqual([
      "Ann private",
    ]);
  });
});


describe("membership changes while a grant is outstanding", () => {
  test.each(["remove", "demote"])("%s invalidates an older grant, but not a new one", async (operation) => {
    const t = setup();
    const { ids, workspaceId } = await seedAcme(t);
    const owner = t.withIdentity(ACME_OWNER);
    await confirmEmail(t, "bob", "bob@acme.test");
    const invite = () => inviteFromBefore(t, { workspaceId, email: "bob@acme.test", role: "admin", invitedBy: "ann" });
    const first = await invite();
    const second = await invite();
    if (operation === "remove") await owner.mutation(api.membership.members.remove, { membershipId: ids.bob! });
    else await owner.mutation(api.membership.members.setRole, { membershipId: ids.bob!, role: "member" });
    const accept = (token: string) => t.withIdentity(ACME_ADMIN).mutation(api.membership.invites.accept, { token });
    for (const original of [first, second]) expect(await code(accept(original))).toBe("INVITE_REVOKED");
    expect((await accept(await invite())).role).toBe("admin");
  });

  test("reused addresses do not inherit another subject's request details or status", async () => {
    const t = setup();
    const email = "zed@elsewhere.test";
    await confirmEmail(t, "zed", email);
    const old = await t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "Zed", note: "Private", company: "Old" });
    await confirmEmail(t, "new-user", email);
    const next = t.withIdentity(person("new-user", email, true));
    expect((await next.query(api.membership.access.me, {})).pendingRequest).toBeNull();
    const current = await next.mutation(api.membership.access.requestAccess, { name: "New" });
    expect(current.requestId).not.toBe(old.requestId);
    const row = await t.run((ctx) => ctx.db.get(current.requestId));
    expect(row?.note).toBeUndefined();
    expect(row?.company).toBeUndefined();
  });

  test("a delayed update cannot revive a deleted identity, even on a timestamp tie", async () => {
    const t = setup();
    const record = internal.membership.emailVerification.recordClerkUser;
    await t.mutation(record, { subject: "zed", primaryEmail: null, primaryEmailVerified: false, deleted: true, eventAt: 20 });
    for (const eventAt of [20, 21]) {
      await t.mutation(record, { subject: "zed", primaryEmail: "zed@elsewhere.test", primaryEmailVerified: true, deleted: false, eventAt });
      expect(await code(t.withIdentity(STRANGER).mutation(api.membership.access.requestAccess, { name: "Zed" }))).toBe("EMAIL_NOT_CONFIRMED");
    }
  });
});
