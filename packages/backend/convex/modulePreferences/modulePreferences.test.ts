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

const CHAT_ONLY = { integrations: false, agents: false, orders: false, requests: false };
const EVERYTHING = { integrations: true, agents: true, orders: true, requests: true };

type T = ReturnType<typeof convexTest>;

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

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const acme = await ctx.db.insert("workspaces", { name: "Acme Kitchens", ownerUserId: "owner", createdAt: now, kind: "company" });
    const beta = await ctx.db.insert("workspaces", { name: "Beta Foods", ownerUserId: "gus", createdAt: now, kind: "company" });
    const seat = (
      workspaceId: Id<"workspaces">,
      userId: string,
      role: "owner" | "admin" | "member",
      status: "active" | "removed" = "active",
    ) =>
      ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.com`,
        role,
        status,
        createdAt: now,
        updatedAt: now,
      });
    await seat(acme, "owner", "owner");
    await seat(acme, "alice", "member");
    await seat(acme, "bob", "member");
    const removed = await seat(acme, "rita", "member", "removed");
    await seat(beta, "gus", "owner");
    // Pending: asked for access and holds an open invite, but no seat yet.
    await ctx.db.insert("accessRequests", {
      email: "pat@example.com",
      name: "Pat",
      userId: "pat",
      status: "pending",
      createdAt: now,
    });
    await ctx.db.insert("invites", {
      workspaceId: acme,
      email: "pat@example.com",
      role: "member",
      tokenHash: "hash",
      invitedBy: "owner",
      expiresAt: now + 86_400_000,
      createdAt: now,
    });
    return { acme, beta, removed };
  });
}

const rows = (t: T) => t.run((ctx) => ctx.db.query("modulePreferences").collect());
const seats = (t: T) => t.run((ctx) => ctx.db.query("memberships").collect());

for (const mode of ["public", "invite_only"] as const) {
  describe(`module preferences (${mode})`, () => {
    beforeEach(() => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      vi.stubEnv("FES_OWNER_EMAILS", "");
      vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
    });
    afterEach(() => vi.unstubAllEnvs());

    test("unconfigured reads null; chat-only is a saved choice, not null", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      expect(await alice.query(api.modulePreferences.get, {})).toBeNull();
      expect(await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme })).toBeNull();
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(CHAT_ONLY);
      await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, orders: true, expectedWorkspaceId: acme });
      expect(await alice.query(api.modulePreferences.get, {})).toEqual({ ...CHAT_ONLY, orders: true });
    });

    test("a tab from before Agents and Integrations had a switch changes the others and leaves those alone", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const target = { expectedWorkspaceId: acme, expectedUserId: "alice" };
      const older = { orders: false, requests: false };
      const save = (subject: string) =>
        t.withIdentity(who(subject)).mutation(api.modulePreferences.save, { ...older, expectedWorkspaceId: acme });
      const alice = t.withIdentity(who("alice"));
      const shown = () => alice.query(api.modulePreferences.get, {});

      // Never chosen: both keep their default, which is on.
      await save("bob");
      expect(await t.withIdentity(who("bob")).query(api.modulePreferences.get, {}))
        .toEqual({ ...CHAT_ONLY, integrations: true, agents: true });

      // Hidden in a newer tab: they stay hidden.
      for (const module of ["integrations", "agents"] as const) {
        await alice.mutation(api.modulePreferences.change, { ...target, change: { kind: "toggle", module, visible: false } });
      }
      expect(await shown()).toEqual({ ...EVERYTHING, integrations: false, agents: false });
      await save("alice");
      expect(await shown()).toEqual(CHAT_ONLY);
      await alice.mutation(api.modulePreferences.change, { ...target, change: { kind: "setup", ...older } });
      expect(await shown()).toEqual(CHAT_ONLY);
    });

    test("a choice saved before Agents and Integrations had a switch still shows both", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const saved = { workspaceId: acme, userId: "alice", orders: false, requests: true, updatedAt: 1 };
      await t.run((ctx) => ctx.db.insert("modulePreferences", saved));
      const alice = t.withIdentity(who("alice"));
      expect(await alice.query(api.modulePreferences.get, {})).toEqual({ ...EVERYTHING, orders: false });
    });

    test("saving the same choice again is a no-op; a change updates the one row", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      const [first] = await rows(t);
      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      expect(await rows(t)).toEqual([first]);
      expect(first).toMatchObject({ workspaceId: acme, userId: "alice", ...EVERYTHING });

      await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme });
      const after = await rows(t);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ _id: first!._id, ...CHAT_ONLY });
    });

    test("each member keeps their own choice", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const bob = t.withIdentity(who("bob"));
      await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme });
      expect(await bob.query(api.modulePreferences.get, {})).toBeNull();
      await bob.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(CHAT_ONLY);
      expect(await bob.query(api.modulePreferences.get, {})).toEqual(EVERYTHING);
      expect(await t.withIdentity(who("gus")).query(api.modulePreferences.get, {})).toBeNull();
    });

    test("choices are per workspace: moving companies starts fresh and the old row waits", async () => {
      const t = convexTest(schema, modules);
      const { acme, beta } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme });

      const moveAlice = (from: Id<"workspaces">, to: Id<"workspaces">) =>
        t.run(async (ctx) => {
          const all = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", "alice")).collect();
          for (const row of all) {
            if (row.workspaceId === from) await ctx.db.patch(row._id, { status: "removed" });
          }
          const there = all.find((row) => row.workspaceId === to);
          if (there) await ctx.db.patch(there._id, { status: "active" });
          else
            await ctx.db.insert("memberships", {
              workspaceId: to,
              userId: "alice",
              email: "alice@example.com",
              role: "member",
              status: "active",
              createdAt: Date.now(),
              updatedAt: Date.now(),
            });
        });

      await moveAlice(acme, beta);
      expect(await alice.query(api.modulePreferences.get, {})).toBeNull();
      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: beta });
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(EVERYTHING);
      const stored = await rows(t);
      expect(stored.map((r) => [r.workspaceId, r.userId, r.orders, r.requests]).sort()).toEqual(
        [
          [acme, "alice", false, false],
          [beta, "alice", true, true],
        ].sort(),
      );

      await moveAlice(beta, acme);
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(CHAT_ONLY);
    });

    test("ids come from the seat: workspace or user args are rejected", async () => {
      const t = convexTest(schema, modules);
      const { acme, beta } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const spoofs: Array<Record<string, unknown>> = [
        { ...EVERYTHING, workspaceId: beta },
        { ...EVERYTHING, userId: "gus" },
        { orders: "yes", requests: true },
        { orders: true },
      ];
      for (const args of spoofs) {
        await expect(alice.mutation(api.modulePreferences.save, { expectedWorkspaceId: acme, ...args } as never)).rejects.toThrow(/Validator|validator|ArgumentValidationError|Object/);
      }
      await expect(alice.mutation(api.modulePreferences.save, EVERYTHING as never)).rejects.toThrow();
      await expect(alice.query(api.modulePreferences.get, { workspaceId: beta } as never)).rejects.toThrow();
      expect(await rows(t)).toEqual([]);
    });

    test("signed-out, no-seat, pending and removed callers are refused", async () => {
      const t = convexTest(schema, modules);
      const { acme, removed } = await seed(t);
      // A row left from when rita still had her seat.
      await t.run((ctx) =>
        ctx.db.insert("modulePreferences", { workspaceId: acme, userId: "rita", ...EVERYTHING, updatedAt: 1 }),
      );
      expect(await code(t.query(api.modulePreferences.get, {}))).toBe("NOT_SIGNED_IN");
      expect(await code(t.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme }))).toBe("NOT_SIGNED_IN");
      for (const subject of ["zed", "pat", "rita"]) {
        const caller = t.withIdentity(who(subject));
        expect(await code(caller.query(api.modulePreferences.get, {}))).toBe("NOT_A_MEMBER");
        expect(await code(caller.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme }))).toBe("NOT_A_MEMBER");
      }
      const left = await rows(t);
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ userId: "rita", ...EVERYTHING, updatedAt: 1 });
      expect((await t.run((ctx) => ctx.db.get(removed)))!.status).toBe("removed");
    });

    test("an unseated platform admin cannot create an owner seat through setup", async () => {
      vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "platform-admin");
      const t = convexTest(schema, modules);
      const workspaceId = await t.run((ctx) => ctx.db.insert("workspaces", {
        kind: "platform", name: "Platform", ownerUserId: "platform-admin", createdAt: 1,
      }));
      const admin = t.withIdentity(who("platform-admin"));
      expect(await admin.query(api.membership.access.me, {})).toMatchObject({
        platformAdmin: true, member: { workspaceId, role: "owner" },
      });
      expect(await seats(t)).toEqual([]);
      const read = await admin.query(api.modulePreferences.get, {});
      const write = await code(admin.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: workspaceId }));
      expect((await seats(t)).length).toBe(0);
      expect(await rows(t)).toEqual([]);
      expect(read).toBe("no_seat");
      expect(write).toBe("NOT_A_MEMBER");
    });

    test("setup cannot create a platform workspace, but a seated admin can save", async () => {
      vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "owner");
      const t = convexTest(schema, modules);
      const admin = t.withIdentity(who("owner"));
      const { acme } = await seed(t);
      const before = await seats(t);
      await admin.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme });
      expect(await admin.query(api.modulePreferences.get, {})).toEqual(CHAT_ONLY);
      expect(await seats(t)).toEqual(before);
      const owner = before.find((s) => s.userId === "owner")!;
      await t.run((ctx) => ctx.db.patch(owner._id, { status: "removed" }));
      const removed = await seats(t);
      const workspaces = await t.run((ctx) => ctx.db.query("workspaces").collect());
      expect(await admin.query(api.modulePreferences.get, {})).toBe("no_seat");
      expect(await code(admin.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme }))).toBe("NOT_A_MEMBER");
      expect(await seats(t)).toEqual(removed);
      expect(await t.run((ctx) => ctx.db.query("workspaces").collect())).toEqual(workspaces);
      expect(await rows(t)).toMatchObject([{ ...CHAT_ONLY, workspaceId: acme }]);
    });

    test("a save queued in the previous workspace cannot write in the next one", async () => {
      const t = convexTest(schema, modules);
      const { acme, beta } = await seed(t);
      const caller = t.withIdentity(who("alice"));
      const queued = { ...CHAT_ONLY, expectedWorkspaceId: acme };
      await t.run(async (ctx) => {
        const original = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", "alice")).unique();
        expect(original?.workspaceId).toBe(acme);
        await ctx.db.patch(original!._id, { status: "removed" });
        await ctx.db.insert("memberships", {
          userId: "alice", workspaceId: beta, email: original!.email, status: "active",
          role: "member", createdAt: 1, updatedAt: 1,
        });
      });
      const afterMove = await seats(t);
      expect(await code(caller.mutation(api.modulePreferences.save, queued))).toBe("WORKSPACE_CHANGED");
      expect(await rows(t)).toEqual([]);
      expect(await seats(t)).toEqual(afterMove);
    });

    test("two tabs hiding different modules do not undo one another", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const hide = (module: "integrations" | "agents" | "orders" | "requests") => ({
        expectedWorkspaceId: acme, expectedUserId: "alice",
        change: { kind: "toggle" as const, module, visible: false },
      });
      const tabA = hide("orders");
      const tabB = hide("requests");
      await alice.mutation(api.modulePreferences.change, tabA);
      expect(await alice.query(api.modulePreferences.get, {})).toEqual({ ...EVERYTHING, orders: false });
      await alice.mutation(api.modulePreferences.change, tabB);
      expect(await alice.query(api.modulePreferences.get, {})).toEqual({ ...EVERYTHING, orders: false, requests: false });
      await alice.mutation(api.modulePreferences.change, hide("agents"));
      await alice.mutation(api.modulePreferences.change, hide("integrations"));
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(CHAT_ONLY);
      const before = await rows(t);
      await alice.mutation(api.modulePreferences.change, tabA);
      expect(await rows(t)).toEqual(before);
    });

    test("a delayed first-time choice never replaces another tab's choice", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const setup = { expectedWorkspaceId: acme, expectedUserId: "alice", change: { kind: "setup" as const, ...CHAT_ONLY } };
      await alice.mutation(api.modulePreferences.change, setup);
      const before = await rows(t);
      await alice.mutation(api.modulePreferences.change, setup);
      expect(await rows(t)).toEqual(before);
      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      expect(await code(alice.mutation(api.modulePreferences.change, setup))).toBe("ALREADY_CONFIGURED");
      expect(await alice.query(api.modulePreferences.get, {})).toEqual(EVERYTHING);
    });

    test("a queued sidebar change cannot land on a teammate's account or the wrong workspace", async () => {
      const t = convexTest(schema, modules);
      const { acme, beta } = await seed(t);
      const payload = { expectedWorkspaceId: acme, expectedUserId: "alice", change: { kind: "setup" as const, ...CHAT_ONLY } };
      const before = await seats(t);
      const bob = t.withIdentity(who("bob"));
      expect(await code(bob.mutation(api.modulePreferences.change, payload))).toBe("ACCOUNT_CHANGED");
      expect(await code(bob.mutation(api.modulePreferences.change, { ...payload, expectedUserId: "bob", expectedWorkspaceId: beta }))).toBe("WORKSPACE_CHANGED");
      expect(await code(t.mutation(api.modulePreferences.change, payload))).toBe("NOT_SIGNED_IN");
      vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "unseated");
      for (const subject of ["rita", "pat", "unseated"]) {
        const caller = t.withIdentity(who(subject));
        expect(await code(caller.mutation(api.modulePreferences.change, { ...payload, expectedUserId: subject }))).toBe("NOT_A_MEMBER");
      }
      expect(await rows(t)).toEqual([]);
      expect(await seats(t)).toEqual(before);
    });

    test("saving changes navigation only, never access", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const before = await seats(t);
      const alice = t.withIdentity(who("alice"));
      const zed = t.withIdentity(who("zed"));
      const overview = await alice.query(api.procurement.overview, {});

      await alice.mutation(api.modulePreferences.save, { ...CHAT_ONLY, expectedWorkspaceId: acme });
      // Hiding Orders and Requests does not lock alice out of them.
      expect(await alice.query(api.procurement.overview, {})).toEqual(overview);
      await expect(alice.query(api.serviceRequests.requests.list, {})).resolves.toBeDefined();

      await alice.mutation(api.modulePreferences.save, { ...EVERYTHING, expectedWorkspaceId: acme });
      // Showing them does not raise her role.
      expect((await alice.query(api.procurement.overview, {})).canApprove).toBe(false);
      // And no saved row lets a seatless account in.
      await t.run((ctx) =>
        ctx.db.insert("modulePreferences", {
          workspaceId: before[0]!.workspaceId,
          userId: "zed",
          ...EVERYTHING,
          updatedAt: 1,
        }),
      );
      expect(await code(zed.query(api.procurement.overview, {}))).toBe("NOT_A_MEMBER");
      expect(await code(zed.query(api.modulePreferences.get, {}))).toBe("NOT_A_MEMBER");
      expect(await seats(t)).toEqual(before);
    });
  });
}
