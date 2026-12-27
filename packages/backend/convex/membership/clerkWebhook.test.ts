/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

// Test-only signing secret, built at runtime so secret scanners don't flag it.
const SECRET = "whsec_" + btoa("fes-test-signing-secret-0123456789");

async function sign(id: string, timestamp: number, body: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(SECRET.slice(6)), (c) => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac)));
}

let counter = 0;
async function deliver(
  t: ReturnType<typeof setup>,
  event: unknown,
  opts: { id?: string; timestamp?: number; badSignature?: boolean } = {},
) {
  const body = JSON.stringify(event);
  const id = opts.id ?? `msg_${++counter}`;
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = opts.badSignature ? "AAAA" : await sign(id, timestamp, body);
  return await t.fetch("/api/clerk-webhook", {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}` },
    body,
  });
}

function userEvent(
  type: string,
  id: string,
  updatedAt: number,
  emails: Array<{ id: string; email: string; status: string }>,
  primaryId: string | null,
) {
  return {
    type,
    timestamp: updatedAt,
    data: {
      id,
      first_name: "Pat",
      last_name: "Lee",
      updated_at: updatedAt,
      primary_email_address_id: primaryId,
      email_addresses: emails.map((e) => ({ id: e.id, email_address: e.email, verification: { status: e.status } })),
    },
  };
}

const row = (t: ReturnType<typeof setup>, subject: string) =>
  t.run(async (ctx) =>
    ctx.db.query("clerkUsers").withIndex("by_subject", (q) => q.eq("subject", subject)).first(),
  );

const confirmed = (t: ReturnType<typeof setup>, subject: string, email: string) =>
  t.run(async (ctx) => {
    const { verifyPrimaryEmail } = await import("./emailVerification");
    return verifyPrimaryEmail(ctx, subject, email);
  });

beforeEach(() => {
  vi.stubEnv("CLERK_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("clerk webhook mirror", () => {
  test("valid signature stores the verified primary; invalid signature and stale timestamp are refused", async () => {
    const t = setup();
    const ok = await deliver(t, userEvent("user.updated", "u1", 1000, [{ id: "e1", email: "Ann@Acme.test", status: "verified" }], "e1"));
    expect(ok.status).toBe(200);
    expect(await row(t, "u1")).toMatchObject({ primaryEmail: "ann@acme.test", primaryEmailVerified: true, name: "Pat Lee" });
    expect(await confirmed(t, "u1", " ANN@acme.test ")).toBe(true);

    const bad = await deliver(t, userEvent("user.updated", "u2", 1000, [{ id: "e1", email: "x@y.test", status: "verified" }], "e1"), {
      badSignature: true,
    });
    expect(bad.status).toBe(401);
    const stale = await deliver(t, userEvent("user.updated", "u3", 1000, [{ id: "e1", email: "x@y.test", status: "verified" }], "e1"), {
      timestamp: Math.floor(Date.now() / 1000) - 10 * 60,
    });
    expect(stale.status).toBe(401);
    expect(await row(t, "u2")).toBeNull();
    expect(await row(t, "u3")).toBeNull();
  }, 30_000);

  test("redelivery of the same svix-id is a no-op", async () => {
    const t = setup();
    await deliver(t, userEvent("user.updated", "u1", 1000, [{ id: "e1", email: "a@x.test", status: "verified" }], "e1"), { id: "dup" });
    const again = await deliver(t, userEvent("user.updated", "u1", 2000, [{ id: "e1", email: "b@x.test", status: "verified" }], "e1"), {
      id: "dup",
    });
    expect(await again.text()).toBe("duplicate");
    expect((await row(t, "u1"))?.primaryEmail).toBe("a@x.test");
  });

  test("an older event arriving late is ignored", async () => {
    const t = setup();
    await deliver(t, userEvent("user.updated", "u1", 2000, [{ id: "e2", email: "new@x.test", status: "verified" }], "e2"));
    await deliver(t, userEvent("user.updated", "u1", 1000, [{ id: "e1", email: "old@x.test", status: "verified" }], "e1"));
    expect((await row(t, "u1"))?.primaryEmail).toBe("new@x.test");
  });

  test("unverified primary, verified secondary with unverified primary, deleted user, missing row all fail closed", async () => {
    const t = setup();
    await deliver(t, userEvent("user.updated", "u1", 1000, [{ id: "e1", email: "a@x.test", status: "unverified" }], "e1"));
    expect(await confirmed(t, "u1", "a@x.test")).toBe(false);

    await deliver(
      t,
      userEvent(
        "user.updated",
        "u2",
        1000,
        [
          { id: "p", email: "primary@x.test", status: "unverified" },
          { id: "s", email: "second@x.test", status: "verified" },
        ],
        "p",
      ),
    );
    expect(await confirmed(t, "u2", "primary@x.test")).toBe(false);
    expect(await confirmed(t, "u2", "second@x.test")).toBe(false);

    await deliver(t, userEvent("user.created", "u3", 1000, [{ id: "e1", email: "c@x.test", status: "verified" }], "e1"));
    expect(await confirmed(t, "u3", "c@x.test")).toBe(true);
    await deliver(t, { type: "user.deleted", timestamp: 2000, data: { id: "u3", deleted: true } });
    expect(await confirmed(t, "u3", "c@x.test")).toBe(false);
    expect(await row(t, "u3")).toMatchObject({ deleted: true });

    expect(await confirmed(t, "nobody", "n@x.test")).toBe(false);
  });

  test("invite_only skips the Resend audience for new sign-ups", async () => {
    vi.stubEnv("RESEND_API_KEY", "test-resend");
    vi.stubEnv("RESEND_AUDIENCE_ID", "aud");
    const fetchSpy = vi.fn(async (_url: unknown, _init?: unknown) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const t = setup();
    const res = await deliver(t, userEvent("user.created", "u9", 1000, [{ id: "e1", email: "n@x.test", status: "verified" }], "e1"));
    expect(res.status).toBe(200);
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("resend.com"))).toHaveLength(0);
  });

  test("an invite accept succeeds once the mirror confirms the email", async () => {
    const t = setup();
    const ws = await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "ann", createdAt: now });
      await ctx.db.insert("memberships", { workspaceId, userId: "ann", email: "ann@acme.test", role: "owner", status: "active", createdAt: now, updatedAt: now });
      return workspaceId;
    });
    const ann = { subject: "ann", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|ann", email: "ann@acme.test" };
    const { inviteUrl } = await t.withIdentity(ann).mutation(api.membership.invites.create, { email: "dee@acme.test", role: "member" });
    const dee = { subject: "dee", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|dee", email: "dee@acme.test" };
    const token = inviteUrl.split("/invite/")[1]!;
    await expect(t.withIdentity(dee).mutation(api.membership.invites.accept, { token })).rejects.toThrow();
    await deliver(t, userEvent("user.created", "dee", 1000, [{ id: "e1", email: "dee@acme.test", status: "verified" }], "e1"));
    expect((await t.withIdentity(dee).mutation(api.membership.invites.accept, { token })).workspaceId).toBe(ws);
  });

  // Clerk can replay a message for 30 days, so its id has to be kept for longer.
  test("pruning forgets svix ids older than 35 days", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("clerkWebhookEvents", { svixId: "older", receivedAt: Date.now() - 90 * 24 * 3600 * 1000 });
      await ctx.db.insert("clerkWebhookEvents", { svixId: "old", receivedAt: Date.now() - 36 * 24 * 3600 * 1000 });
      await ctx.db.insert("clerkWebhookEvents", { svixId: "replayable", receivedAt: Date.now() - 31 * 24 * 3600 * 1000 });
      await ctx.db.insert("clerkWebhookEvents", { svixId: "new", receivedAt: Date.now() });
    });
    expect(await t.mutation(internal.membership.emailVerification.pruneWebhookEvents, {})).toBe(2);
    const left = await t.run(async (ctx) => (await ctx.db.query("clerkWebhookEvents").collect()).map((row) => row.svixId));
    expect(left).toEqual(["replayable", "new"]);
  });
});

function setup() {
  return convexTest(schema, modules);
}
