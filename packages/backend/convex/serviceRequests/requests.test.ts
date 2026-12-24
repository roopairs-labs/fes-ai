/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

const who = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
  email: `${subject}@example.com`,
  emailVerified: true,
});

const request = {
  company: { name: "Bay Cold Service", phone: "(415) 555-0100", source: "fes" as const, slug: "bay-cold" },
  equipment: "Walk-in cooler",
  brand: "True",
  problem: "Box is at 48F and climbing since this morning.",
  urgency: "today" as const,
  zip: "94122",
  contactName: "Jo Manager",
  contactPhone: "415-555-0199",
};

type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const acme = await ctx.db.insert("workspaces", { name: "Acme Kitchens", ownerUserId: "owner", createdAt: now });
    const other = await ctx.db.insert("workspaces", { name: "Other Co", ownerUserId: "outsider", createdAt: now });
    const seat = (workspaceId: Id<"workspaces">, userId: string, role: "owner" | "admin" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.com`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    await seat(acme, "owner", "owner");
    await seat(acme, "admin", "admin");
    await seat(acme, "alice", "member");
    await seat(acme, "bob", "member");
    await seat(other, "outsider", "owner");
    return { acme, other };
  });
}

for (const mode of ["public", "invite_only"] as const) {
  describe(`service requests (${mode})`, () => {
    beforeEach(() => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      vi.stubEnv("FES_OWNER_EMAILS", "");
    });
    afterEach(() => vi.unstubAllEnvs());

    test("a non-member can't create, list or read", async () => {
      const t = convexTest(schema, modules);
      await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, request);
      const stranger = t.withIdentity(who("stranger"));
      await expect(stranger.mutation(api.serviceRequests.requests.create, request)).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(stranger.query(api.serviceRequests.requests.list, {})).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(stranger.query(api.serviceRequests.requests.get, { id })).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(t.query(api.serviceRequests.requests.list, {})).rejects.toThrow(/Sign in/);
    });

    test("create records a submitted request for the workspace, with history", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, {
        ...request,
        problem: "  Box is warm.  ",
      });
      const row = await t.withIdentity(who("bob")).query(api.serviceRequests.requests.get, { id });
      expect(row?.workspaceId).toBe(acme);
      expect(row?.status).toBe("submitted");
      expect(row?.problem).toBe("Box is warm.");
      expect(row?.createdBy).toBe("alice");
      expect(row?.mine).toBe(false);
      expect(row?.statusHistory).toHaveLength(1);
      const mine = await t.withIdentity(who("alice")).query(api.serviceRequests.requests.list, {});
      expect(mine.map((r) => r._id)).toEqual([id]);
      expect(mine[0].mine).toBe(true);
    });

    test("create validates lengths, ZIP and phone", async () => {
      const t = convexTest(schema, modules);
      await seed(t);
      const alice = t.withIdentity(who("alice"));
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...request, problem: "hi" })).rejects.toThrow(/at least 5/);
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...request, zip: "9412" })).rejects.toThrow(/ZIP/);
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...request, contactPhone: "123" })).rejects.toThrow(/7 digits/);
      await expect(
        alice.mutation(api.serviceRequests.requests.create, { ...request, equipment: "x".repeat(121) }),
      ).rejects.toThrow(/at most 120/);
    });

    test("another workspace can't read, list or change it", async () => {
      const t = convexTest(schema, modules);
      await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, request);
      const outsider = t.withIdentity(who("outsider"));
      expect(await outsider.query(api.serviceRequests.requests.get, { id })).toBeNull();
      expect(await outsider.query(api.serviceRequests.requests.list, {})).toEqual([]);
      await expect(
        outsider.mutation(api.serviceRequests.requests.updateStatus, { id, status: "contacted" }),
      ).rejects.toThrow(/isn't here/);
      await expect(outsider.mutation(api.serviceRequests.requests.cancel, { id })).rejects.toThrow(/isn't here/);
    });

    test("creator and admins move status; another member can't; terminal reopens for admins only", async () => {
      const t = convexTest(schema, modules);
      await seed(t);
      const alice = t.withIdentity(who("alice"));
      const id = await alice.mutation(api.serviceRequests.requests.create, request);
      await expect(
        t.withIdentity(who("bob")).mutation(api.serviceRequests.requests.updateStatus, { id, status: "contacted" }),
      ).rejects.toThrow(/Only the person who made this request or an admin/);
      await alice.mutation(api.serviceRequests.requests.updateStatus, { id, status: "contacted", note: "Left a voicemail" });
      await t.withIdentity(who("admin")).mutation(api.serviceRequests.requests.updateStatus, { id, status: "scheduled" });
      await expect(alice.mutation(api.serviceRequests.requests.updateStatus, { id, status: "draft" })).rejects.toThrow(/draft/);
      await alice.mutation(api.serviceRequests.requests.cancel, { id });
      await expect(alice.mutation(api.serviceRequests.requests.updateStatus, { id, status: "submitted" })).rejects.toThrow(
        /Only an admin can reopen/,
      );
      await t.withIdentity(who("owner")).mutation(api.serviceRequests.requests.updateStatus, { id, status: "submitted" });
      const row = await alice.query(api.serviceRequests.requests.get, { id });
      expect(row?.statusHistory.map((h) => h.status)).toEqual(["submitted", "contacted", "scheduled", "cancelled", "submitted"]);
      expect(row?.statusHistory[1]).toMatchObject({ by: "alice", note: "Left a voicemail" });
      const cancelled = await alice.query(api.serviceRequests.requests.list, { status: "submitted" });
      expect(cancelled).toHaveLength(1);
    });

    test("a thread link is kept only for the caller's own chat", async () => {
      const t = convexTest(schema, modules);
      await seed(t);
      const threadId = await t.run(async (ctx) =>
        ctx.db.insert("threads", { userId: "bob", title: "Cooler", createdAt: 1, updatedAt: 1 }),
      );
      const aliceId = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, { ...request, threadId });
      expect((await t.withIdentity(who("alice")).query(api.serviceRequests.requests.get, { id: aliceId }))?.threadId).toBeUndefined();
      const id = await t.withIdentity(who("bob")).mutation(api.serviceRequests.requests.create, { ...request, threadId });
      expect((await t.withIdentity(who("bob")).query(api.serviceRequests.requests.get, { id }))?.threadId).toBe(threadId);
    });
  });
}
