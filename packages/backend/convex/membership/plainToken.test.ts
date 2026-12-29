/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { identifyCustomer } from "../autumn";
import schema from "../schema";
import { takeOffer } from "./invites.fixtures";

/* Clerk's native Convex integration sends the plain session token
   (aud "convex"): sub, iss, sid and friends, but no email and no
   email_verified. These tests use that shape. The webhook row in
   clerkUsers is the only source of a person's address. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";

function plain(subject: string) {
  return { subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` };
}
function templated(subject: string, email: string) {
  return { ...plain(subject), email, emailVerified: true };
}

const DAVID = plain("user_david");
const ANN = plain("ann");

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

let clock = 1_000;
async function mirror(
  t: T,
  subject: string,
  email: string | null,
  opts: { verified?: boolean; deleted?: boolean; name?: string } = {},
) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    ...(opts.name ? { name: opts.name } : {}),
    primaryEmailVerified: opts.verified ?? true,
    deleted: opts.deleted ?? false,
    eventAt: ++clock,
  });
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    return data?.code ? String(data.code) : `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

async function seedAcme(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "ann",
      email: "ann@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    return workspaceId;
  });
}

async function invite(t: T, email: string) {
  const { inviteUrl } = await t
    .withIdentity(ANN)
    .mutation(api.membership.invites.create, { email, role: "member" });
  return inviteUrl.split("/invite/")[1]!;
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("requestAccess with the plain session token", () => {
  test("succeeds with a verified row and stores the row's address", async () => {
    const t = setup();
    await mirror(t, "zed", "Zed@Elsewhere.test");
    const { requestId } = await t
      .withIdentity(plain("zed"))
      .mutation(api.membership.access.requestAccess, { name: "Zed" });
    const row = await t.run(async (ctx) => ctx.db.get(requestId));
    expect(row).toMatchObject({ email: "zed@elsewhere.test", userId: "zed", status: "pending" });
  });

  test("me shows pending, then denied, with no token email", async () => {
    const t = setup();
    await mirror(t, "zed", "zed@elsewhere.test");
    const asZed = t.withIdentity(plain("zed"));
    const { requestId } = await asZed.mutation(api.membership.access.requestAccess, { name: "Zed" });
    expect((await asZed.query(api.membership.access.me, {})).pendingRequest).toMatchObject({ status: "pending" });
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, { requestId, decision: "deny" });
    expect((await asZed.query(api.membership.access.me, {})).pendingRequest).toMatchObject({ status: "denied" });
  });

  test.each([
    ["missing row", null],
    ["unverified row", { verified: false }],
    ["deleted row", { deleted: true }],
  ] as const)("fails closed: %s", async (_label, opts) => {
    const t = setup();
    if (opts) await mirror(t, "zed", "zed@elsewhere.test", opts);
    expect(
      await code(t.withIdentity(plain("zed")).mutation(api.membership.access.requestAccess, { name: "Zed" })),
    ).toBe("EMAIL_NOT_CONFIRMED");
  });

  test("a token email that differs from the row fails; a matching one passes", async () => {
    const t = setup();
    await mirror(t, "zed", "zed@new.test");
    expect(
      await code(
        t.withIdentity(templated("zed", "zed@old.test")).mutation(api.membership.access.requestAccess, { name: "Zed" }),
      ),
    ).toBe("EMAIL_NOT_CONFIRMED");
    expect((await t.withIdentity(templated("zed", "zed@old.test")).query(api.membership.access.me, {})).pendingRequest).toBeNull();
    expect(
      await code(
        t.withIdentity(templated("zed", " ZED@new.test ")).mutation(api.membership.access.requestAccess, { name: "Zed" }),
      ),
    ).toBeUndefined();
  });

  test("approval re-checks the row: the seat takes the address it holds by then", async () => {
    const t = setup();
    await mirror(t, "zed", "zed@elsewhere.test");
    const { requestId } = await t
      .withIdentity(plain("zed"))
      .mutation(api.membership.access.requestAccess, { name: "Zed" });
    await mirror(t, "zed", "zed@other.test");
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "new_workspace", name: "Zed Co" },
    });
    await takeOffer(t, "zed");
    const seats = await t.run(async (ctx) => ctx.db.query("memberships").collect());
    expect(seats).toMatchObject([{ userId: "zed", email: "zed@other.test", status: "active" }]);
  });
});

describe("invite accept with the plain session token", () => {
  test("succeeds with a verified row matching the invite", async () => {
    const t = setup();
    const workspaceId = await seedAcme(t);
    const token = await invite(t, "dee@acme.test");
    await mirror(t, "dee", "DEE@acme.test");
    const res = await t.withIdentity(plain("dee")).mutation(api.membership.invites.accept, { token });
    expect(res.workspaceId).toBe(workspaceId);
    const me = await t.withIdentity(plain("dee")).query(api.membership.access.me, {});
    expect(me.member).toMatchObject({ workspaceId, role: "member", email: "dee@acme.test" });
  });

  test.each([
    ["missing row", null],
    ["unverified row", { verified: false }],
    ["deleted row", { deleted: true }],
  ] as const)("fails closed: %s", async (_label, opts) => {
    const t = setup();
    await seedAcme(t);
    const token = await invite(t, "dee@acme.test");
    if (opts) await mirror(t, "dee", "dee@acme.test", opts);
    expect(await code(t.withIdentity(plain("dee")).mutation(api.membership.invites.accept, { token }))).toBe(
      "EMAIL_NOT_CONFIRMED",
    );
  });

  test("token email differing from the row fails; row differing from the invite is a mismatch", async () => {
    const t = setup();
    await seedAcme(t);
    const token = await invite(t, "dee@acme.test");
    await mirror(t, "dee", "dee@acme.test");
    expect(
      await code(t.withIdentity(templated("dee", "old@acme.test")).mutation(api.membership.invites.accept, { token })),
    ).toBe("EMAIL_NOT_CONFIRMED");
    await mirror(t, "dee", "someone@else.test");
    expect(await code(t.withIdentity(plain("dee")).mutation(api.membership.invites.accept, { token }))).toBe(
      "INVITE_EMAIL_MISMATCH",
    );
  });
});

describe("platform admin is decided by subject only", () => {
  test("plain-token admin bootstraps with the row's address, or none without a row", async () => {
    const t = setup();
    expect((await t.withIdentity(DAVID).query(api.membership.access.me, {})).platformAdmin).toBe(true);
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    let seat = await t.run(async (ctx) => ctx.db.query("memberships").first());
    expect(seat).toMatchObject({ userId: "user_david", role: "owner", email: "" });

    const t2 = setup();
    await mirror(t2, "user_david", "David@Roopairs.com");
    await t2.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    seat = await t2.run(async (ctx) => ctx.db.query("memberships").first());
    expect(seat).toMatchObject({ userId: "user_david", email: "david@roopairs.com" });
    expect((await t2.withIdentity(DAVID).query(api.membership.access.me, {})).member?.email).toBe("david@roopairs.com");
  });

  test("a verified owner-list address on another subject is not an admin", async () => {
    const t = setup();
    await mirror(t, "imposter", "david@roopairs.com");
    const me = await t.withIdentity(plain("imposter")).query(api.membership.access.me, {});
    expect(me).toMatchObject({ platformAdmin: false, member: null });
    expect(await code(t.withIdentity(plain("imposter")).query(api.membership.access.listRequests, {}))).toBe("FORBIDDEN");
  });

  test("bootstrapOwner checks the subject, not the email", async () => {
    const t = setup();
    expect(
      await code(t.mutation(internal.membership.members.bootstrapOwner, { userId: "imposter", email: "david@roopairs.com" })),
    ).toBe("FORBIDDEN");
    const res = await t.mutation(internal.membership.members.bootstrapOwner, { userId: "user_david", email: "any@where.test" });
    expect(res.membershipId).toBeTruthy();
  });
});

describe("names and profiles without token claims", () => {
  test("an accepted invite labels the seat with the mirrored name", async () => {
    const t = setup();
    await seedAcme(t);
    const token = await invite(t, "dee@acme.test");
    await mirror(t, "dee", "dee@acme.test", { name: "Dee Diaz" });
    await t.withIdentity(plain("dee")).mutation(api.membership.invites.accept, { token });
    const roster = await t.withIdentity(ANN).query(api.membership.members.list, {});
    expect(roster.find((m) => m.email === "dee@acme.test")?.name).toBe("Dee Diaz");
  });

  test("the platform admin seat gets the mirrored name", async () => {
    const t = setup();
    await mirror(t, "user_david", "david@roopairs.com", { name: "David B" });
    await t.withIdentity(DAVID).mutation(api.threads.purgeIncognito, {});
    const seat = await t.run(async (ctx) => ctx.db.query("memberships").first());
    expect(seat).toMatchObject({ name: "David B", email: "david@roopairs.com" });
  });

  test("Platinum interest works with the plain token, using the mirrored email", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", { name: "Ann Alvarez" });
    await t.withIdentity(ANN).mutation(api.platinum.expressInterest, { plan: "platinum" });
    const row = await t.run(async (ctx) => ctx.db.query("platinumInterest").first());
    expect(row).toMatchObject({ email: "ann@acme.test", name: "Ann Alvarez" });
  });

  test("Platinum interest fails closed with EMAIL_NOT_CONFIRMED when the mirror row is missing", async () => {
    const t = setup();
    // A seat email and a token email are both known here; neither is proof of ownership.
    await seedAcme(t);
    expect(
      await code(t.withIdentity(ANN).mutation(api.platinum.expressInterest, { plan: "platinum" })),
    ).toBe("EMAIL_NOT_CONFIRMED");
    expect(
      await code(
        t
          .withIdentity(templated("ann", "ann@acme.test"))
          .mutation(api.platinum.expressInterest, { plan: "platinum" }),
      ),
    ).toBe("EMAIL_NOT_CONFIRMED");
    expect(await t.run(async (ctx) => ctx.db.query("platinumInterest").first())).toBeNull();
  });

  test("Platinum interest fails closed on an unverified mirror row", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", { verified: false });
    expect(
      await code(t.withIdentity(ANN).mutation(api.platinum.expressInterest, { plan: "platinum" })),
    ).toBe("EMAIL_NOT_CONFIRMED");
  });

  test("an approved request seats the person under their mirrored Clerk name", async () => {
    const t = setup();
    await mirror(t, "zed", "zed@elsewhere.test", { name: "Zed Zimmer" });
    const { requestId } = await t
      .withIdentity(plain("zed"))
      .mutation(api.membership.access.requestAccess, { name: "zz" });
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "new_workspace", name: "Zed Co" },
    });
    await takeOffer(t, "zed");
    const seat = await t.run(async (ctx) =>
      ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", "zed"))
        .first(),
    );
    expect(seat).toMatchObject({ name: "Zed Zimmer", email: "zed@elsewhere.test" });
  });

  test("without a mirrored name, approval falls back to the name on the request", async () => {
    const t = setup();
    await mirror(t, "zed", "zed@elsewhere.test");
    const { requestId } = await t
      .withIdentity(plain("zed"))
      .mutation(api.membership.access.requestAccess, { name: "Zed" });
    await t.withIdentity(DAVID).mutation(api.membership.access.decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "new_workspace", name: "Zed Co" },
    });
    await takeOffer(t, "zed");
    const seat = await t.run(async (ctx) =>
      ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", "zed"))
        .first(),
    );
    expect(seat?.name).toBe("Zed");
  });
});

describe("billing uses the workspace and locked chats use the mirror, never token claims", () => {
  beforeEach(() => vi.stubEnv("FES_WORKSPACE_BILLING", "on"));
  type Identity = Parameters<T["withIdentity"]>[0];
  type AnyRef = Parameters<T["query"]>[0];
  /** An action-shaped ctx for identifyCustomer: auth plus runQuery/runMutation
   *  under the same identity, the way Autumn's actions call it. */
  function actionCtx(t: T, identity: Identity) {
    const as = t.withIdentity(identity);
    return {
      auth: { getUserIdentity: async () => identity },
      runQuery: (ref: AnyRef, args: Record<string, unknown>) =>
        as.query(ref, args as never),
      runMutation: (ref: Parameters<T["mutation"]>[0], args: Record<string, unknown>) =>
        as.mutation(ref, args as never),
    } as unknown as Parameters<typeof identifyCustomer>[0];
  }

  test("Autumn gets the workspace name, not the mirrored member email or name", async () => {
    const t = setup();
    const workspaceId = await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", { name: "Ann Alvarez" });
    expect(await identifyCustomer(actionCtx(t, ANN))).toEqual({
      customerId: `workspace_${workspaceId}`,
      customerData: { name: "Acme HVAC" },
    });
  });

  test("Autumn never gets a billing contact from token claims", async () => {
    const t = setup();
    const workspaceId = await seedAcme(t);
    const claims = {
      ...plain("ann"),
      email: "someone-else@evil.test",
      emailVerified: false,
      name: "Token Name",
      givenName: "Token",
      familyName: "Name",
    };
    expect(await identifyCustomer(actionCtx(t, claims))).toEqual({
      customerId: `workspace_${workspaceId}`,
      customerData: { name: "Acme HVAC" },
    });
  });

  test("Autumn never gets an unverified mirrored address", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", { verified: false, name: "Ann Alvarez" });
    const result = await identifyCustomer(actionCtx(t, ANN));
    expect(result?.customerData).toEqual({ name: "Acme HVAC" });
  });

  test("a locked turn's preflight carries the mirrored name for the prompt", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", { name: "Ann Alvarez" });
    const { threadId, assistantId } = await t.run(async (ctx) => {
      const now = Date.now();
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Locked",
        createdAt: now,
        updatedAt: now,
        lock: { version: 1, salt: "s", iterations: 1, passwordWrapped: "p", recoveryWrapped: "r" },
      });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        createdAt: now,
        updatedAt: now,
      });
      return { threadId, assistantId };
    });
    const preflight = await t.query(internal.lockedThreads.turnPreflight, {
      userId: "ann",
      threadId,
      assistantId,
    });
    expect(preflight.userName).toBe("Ann Alvarez");
  });

  test("profiles for review labels ignore token name and email claims", async () => {
    const t = setup();
    // No mirror row and no seat: only the token knows a name and address.
    const claims = {
      ...plain("zoe"),
      email: "zoe@unverified.test",
      name: "Zoe Token",
    };
    const profile = await t.run(async (ctx) => {
      const { profileFor } = await import("./guard");
      return await profileFor(ctx, claims as never);
    });
    expect(profile).toEqual({ email: null, name: undefined });
  });
});

describe("a token email never outranks the seat or the mirror", () => {
  test("a seated member's email comes from the seat, not a verified token claim", async () => {
    const t = setup();
    await seedAcme(t);
    const me = await t
      .withIdentity(templated("ann", "someone-else@evil.test"))
      .query(api.membership.access.me, {});
    expect(me.member?.email).toBe("ann@acme.test");
  });

  test("a platform admin's label comes from the mirror, not a verified token claim", async () => {
    const t = setup();
    await mirror(t, "user_david", "david@roopairs.com");
    const me = await t
      .withIdentity(templated("user_david", "spoof@evil.test"))
      .query(api.membership.access.me, {});
    expect(me.member?.email).toBe("david@roopairs.com");
  });
});
