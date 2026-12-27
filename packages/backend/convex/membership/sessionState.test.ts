/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

/* Who counts as signed in, by the session claims in
   https://clerk.com/docs/guides/sessions/session-tokens. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";

type Claims = { sts?: string; act?: { iss: string; sid: string; sub: string } };

const ACTIVE: Claims = { sts: "active" };
const NOT_SIGNED_IN: Array<[string, Claims]> = [
  ["sts pending", { sts: "pending" }],
  [
    "act present",
    { sts: "active", act: { iss: "https://dashboard.clerk.com", sid: "sess_operator", sub: "user_operator" } },
  ],
];

const as = (subject: string, claims: Claims) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
  sid: `sess_${subject}`,
  ...claims,
});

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

async function mirror(t: T, subject: string, email: string) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: true,
    deleted: false,
    eventAt: 1_000,
  });
}

async function seedAcme(t: T) {
  await mirror(t, "ann", "ann@acme.test");
  await t.run(async (ctx) => {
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
  });
}

const seats = (t: T, userId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(5),
  );

/** Whether each store says this person installed the one listing it has. */
async function installed(t: T, claims: Claims) {
  const ann = t.withIdentity(as("ann", claims));
  const [integration] = await ann.query(api.integrationStore.listStore, {});
  const [skill] = await ann.query(api.skillStore.listStore, {});
  return { integration: integration!.installedServerId !== null, skill: skill!.installed };
}

async function installFromBothStores(t: T) {
  await t.run(async (ctx) => {
    const listing = { userId: "dev", enabled: true, status: "approved" as const, createdAt: 1, updatedAt: 1 };
    const mine = { userId: "ann", enabled: true, createdAt: 1, updatedAt: 1 };
    const url = "https://mcp.parts.test/mcp";
    const integrationId = await ctx.db.insert("integrations", { ...listing, name: "Parts lookup", mcpUrl: url, authMode: "none" });
    await ctx.db.insert("mcpServers", { ...mine, name: "Parts lookup", url, integrationId });
    const skillId = await ctx.db.insert("skills", { ...listing, name: "Refrigerant math", instructions: "Show your work." });
    await ctx.db.insert("skillInstalls", { ...mine, skillId });
  });
}

/** A chat of Ann's with one file in it. Returns where to download the file. */
async function attachmentPath(t: T): Promise<string> {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["fan motor,2"], { type: "text/csv" }));
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Parts", createdAt: 1, updatedAt: 1 });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "user",
      content: "Price these",
      attachments: [{ id: "file", name: "parts.csv", size: 11, type: "text/csv", storageId }],
      createdAt: 1,
      updatedAt: 1,
    });
    return `/sharing/attachment?messageId=${messageId}&attachmentId=file`;
  });
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
});
afterEach(() => vi.unstubAllEnvs());

test("an active session is signed in", async () => {
  const t = setup();
  await seedAcme(t);
  const ann = t.withIdentity(as("ann", ACTIVE));
  expect(await ann.query(api.membership.access.me, {})).toMatchObject({ signedIn: true, member: { role: "owner" } });
  expect(await ann.query(api.membership.members.list, {})).toHaveLength(1);
});

describe.each(NOT_SIGNED_IN)("%s: signed out", (_label, claims) => {
  test("a member's app", async () => {
    const t = setup();
    await seedAcme(t);
    const ann = t.withIdentity(as("ann", claims));
    expect(await ann.query(api.membership.access.me, {})).toMatchObject({ signedIn: false, member: null });
    expect(await code(ann.query(api.membership.members.list, {}))).toBe("NOT_SIGNED_IN");
    expect(
      await code(ann.query(api.threads.listPage, { paginationOpts: { numItems: 5, cursor: null } })),
    ).toBe("NOT_SIGNED_IN");
    expect(await code(ann.mutation(api.membership.invites.create, { email: "bob@acme.test", role: "member" }))).toBe(
      "NOT_SIGNED_IN",
    );
  });

  test("access requests and invites", async () => {
    const t = setup();
    await seedAcme(t);
    await mirror(t, "bob", "bob@acme.test");
    const { inviteUrl } = await t
      .withIdentity(as("ann", ACTIVE))
      .mutation(api.membership.invites.create, { email: "bob@acme.test", role: "member" });
    const token = inviteUrl.split("/invite/")[1]!;
    const bob = t.withIdentity(as("bob", claims));
    expect(await code(bob.mutation(api.membership.access.requestAccess, { name: "Bob" }))).toBe("NOT_SIGNED_IN");
    expect(await code(bob.mutation(api.membership.invites.accept, { token }))).toBe("NOT_SIGNED_IN");
    expect(await seats(t, "bob")).toEqual([]);
  });

  test("platform admin powers", async () => {
    const t = setup();
    await mirror(t, "user_david", "david@roopairs.test");
    const david = t.withIdentity(as("user_david", claims));
    expect(await david.query(api.membership.access.me, {})).toMatchObject({ signedIn: false, platformAdmin: false });
    expect(await code(david.query(api.membership.access.listRequests, { status: "pending" }))).toBe("NOT_SIGNED_IN");
    expect(await code(david.mutation(api.membership.invites.create, { email: "x@acme.test", role: "member" }))).toBe(
      "NOT_SIGNED_IN",
    );
    expect(await seats(t, "user_david")).toEqual([]);
  });

  test("the stores", async () => {
    const t = setup();
    await installFromBothStores(t);
    expect(await installed(t, ACTIVE)).toEqual({ integration: true, skill: true });
    expect(await installed(t, claims)).toEqual({ integration: false, skill: false });
  });

  test("a chat's files", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const t = setup();
    await seedAcme(t);
    const path = await attachmentPath(t);
    expect((await t.withIdentity(as("ann", ACTIVE)).fetch(path)).status).toBe(200);
    expect((await t.withIdentity(as("ann", claims)).fetch(path)).status).toBe(401);
  });

  test("the app while it is open to everyone", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const chats = (who: Claims) => t.withIdentity(as("ann", who)).query(api.threads.listForCurrentUser, {});
    expect(await chats(ACTIVE)).toEqual([]);
    expect(await code(chats(claims))).toBe("NOT_SIGNED_IN");
  });
});
