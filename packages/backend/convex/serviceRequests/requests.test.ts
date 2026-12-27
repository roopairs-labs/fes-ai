/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { MAX_STATUS_HISTORY, nextServiceJobKey } from "./validators";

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

let keys = 0;
/** What an opened form sends: its workspace, a fresh key, the fields. */
const form = (workspaceId: Id<"workspaces">, requestKey = `form-key-${++keys}`) => ({
  ...request,
  workspaceId,
  requestKey,
});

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

    test("finds unfinished jobs behind 210 closed ones and pages all matching history without gaps", async () => {
      const t = convexTest(schema, modules);
      const { acme, other } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const { list, listPage, get, updateStatus } = api.serviceRequests.requests;
      const scope = { workspaceId: acme, expectedActorUserId: "alice" };
      const opts = { numItems: 25, cursor: null };
      const { old, closed } = await t.run(async (ctx) => {
        const insert = (workspaceId: Id<"workspaces">, status: "completed" | "scheduled", updatedAt: number) =>
          ctx.db.insert("serviceRequests", {
            ...request,
            workspaceId,
            createdBy: "alice",
            status,
            createdAt: 1,
            updatedAt,
            statusHistory: [{ status, by: "alice", at: 1 }],
          });
        const old = await insert(acme, "scheduled", 1);
        const closed = [];
        for (let n = 0; n < 210; n++) closed.push(await insert(acme, "completed", 2));
        await insert(other, "scheduled", 3);
        return { old, closed };
      });
      expect(await alice.query(list, {})).toHaveLength(200); // Compatibility contract for old tabs.
      expect((await alice.query(list, { status: "scheduled" })).map((r) => r._id)).toEqual([old]);
      const slice = await alice.query(listPage, { ...scope, status: "scheduled", paginationOpts: opts });
      expect(slice.page.map((r) => r._id)).toEqual([old]);
      expect(slice.page[0]).not.toHaveProperty("contactPhone");
      expect(slice.page[0]).not.toHaveProperty("statusHistory");
      for (const status of [undefined, "completed"] as const) {
        let cursor: string | null = null;
        const ids = [];
        for (let n = 0; n < 12; n++) {
          const page: typeof slice = await alice.query(listPage, {
            ...scope,
            status,
            paginationOpts: { ...opts, cursor },
          });
          expect(page.page.length).toBeLessThanOrEqual(25);
          ids.push(...page.page.map((r) => r._id));
          if (page.isDone) break;
          expect(page.continueCursor).not.toBe(cursor);
          cursor = page.continueCursor;
        }
        expect(ids.length).toBe(status ? 210 : 211);
        expect(new Set(ids)).toEqual(new Set(status ? closed : [old, ...closed]));
      }
      await alice.mutation(updateStatus, {
        id: old,
        expectedActorUserId: "alice",
        status: "completed",
        note: "Repair finished",
      });
      expect((await alice.query(listPage, { ...scope, status: "scheduled", paginationOpts: opts })).page).toEqual([]);
      expect((await alice.query(listPage, { ...scope, status: "completed", paginationOpts: opts })).page[0]._id).toBe(
        old,
      );
      const selected = await alice.query(get, { ...scope, id: old });
      expect(selected?.statusHistory.map((e) => e.status)).toEqual(["scheduled", "completed"]);
      expect(selected?.statusHistory.at(-1)?.note).toBe("Repair finished");
      await expect(alice.query(listPage, { ...scope, paginationOpts: { ...opts, numItems: 10000 } })).rejects.toThrow(
        /1 and 100/,
      );
    });

    test("cached page and detail addresses cannot be reused after user, workspace or Requests access changes", async () => {
      const t = convexTest(schema, modules);
      const { acme, other } = await seed(t);
      const alice = t.withIdentity(who("alice")),
        bob = t.withIdentity(who("bob"));
      const { create, listPage, get } = api.serviceRequests.requests;
      const id = await alice.mutation(create, form(acme));
      const scope = { workspaceId: acme, expectedActorUserId: "alice" };
      const args = { ...scope, paginationOpts: { cursor: null, numItems: 10 } };
      await expect(bob.query(listPage, args)).rejects.toThrow(/account changed/i);
      await expect(bob.query(get, { ...scope, id })).rejects.toThrow(/account changed/i);
      await expect(alice.query(listPage, { ...args, workspaceId: other })).rejects.toThrow(/workspace changed/i);
      await expect(alice.query(get, { ...scope, workspaceId: other, id })).rejects.toThrow(/workspace changed/i);
      await expect(t.query(listPage, args)).rejects.toThrow(/sign in/i);
      await t.run((ctx) =>
        ctx.db.insert("workspaceModules", {
          workspaceId: acme,
          userId: "alice",
          orders: true,
          requests: false,
          updatedBy: "owner",
          updatedAt: 2,
        }),
      );
      await expect(alice.query(listPage, args)).rejects.toThrow(/turned off/);
      await expect(alice.query(get, { ...scope, id })).rejects.toThrow(/turned off/);
    });

    test("a non-member can't create, list or read", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, form(acme));
      const stranger = t.withIdentity(who("stranger"));
      await expect(stranger.mutation(api.serviceRequests.requests.create, form(acme))).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(stranger.query(api.serviceRequests.requests.list, {})).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(stranger.query(api.serviceRequests.requests.get, { id })).rejects.toThrow(/access|NOT_A_MEMBER/);
      await expect(t.query(api.serviceRequests.requests.list, {})).rejects.toThrow(/Sign in/);
    });

    test("create records a submitted request for the workspace, with history", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, {
        ...form(acme),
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
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...form(acme), problem: "hi" })).rejects.toThrow(/at least 5/);
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...form(acme), zip: "9412" })).rejects.toThrow(/ZIP/);
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...form(acme), contactPhone: "123" })).rejects.toThrow(/7 digits/);
      await expect(
        alice.mutation(api.serviceRequests.requests.create, { ...form(acme), equipment: "x".repeat(121) }),
      ).rejects.toThrow(/at most 120/);
    });

    test("a company listed by many manufacturers is recorded, and a retried Submit finds the same row", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const sent = form(acme);
      const company = { ...sent.company, sourceLabel: `Listed by ${"Hobart, ".repeat(80)}True` };
      const id = await alice.mutation(api.serviceRequests.requests.create, { ...sent, company });
      expect(await alice.mutation(api.serviceRequests.requests.create, { ...sent, company })).toBe(id);
      const row = await alice.query(api.serviceRequests.requests.get, { id });
      expect(row?.company.sourceLabel).toMatch(/^Listed by Hobart, .*Hobart…$/);
    });

    test("another workspace can't read, list or change it", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const id = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, form(acme));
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
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const id = await alice.mutation(api.serviceRequests.requests.create, form(acme));
      await expect(
        t.withIdentity(who("bob")).mutation(api.serviceRequests.requests.updateStatus, { id, status: "contacted" }),
      ).rejects.toThrow(/Only the person who made this request or an admin/);
      const { updateStatus, cancel } = api.serviceRequests.requests;
      await alice.mutation(updateStatus, { id, status: "contacted", note: "Left a voicemail", expectedRevision: 1 });
      await t.withIdentity(who("admin")).mutation(updateStatus, { id, status: "scheduled", expectedRevision: 2 });
      await expect(alice.mutation(updateStatus, { id, status: "draft", expectedRevision: 3 })).rejects.toThrow(/draft/);
      await alice.mutation(cancel, { id, expectedRevision: 3 });
      await expect(alice.mutation(updateStatus, { id, status: "submitted", expectedRevision: 4 })).rejects.toThrow(
        /Only an admin can reopen/,
      );
      await t.withIdentity(who("owner")).mutation(updateStatus, { id, status: "submitted", expectedRevision: 4 });
      const row = await alice.query(api.serviceRequests.requests.get, { id });
      expect(row?.statusHistory.map((h) => h.status)).toEqual(["submitted", "contacted", "scheduled", "cancelled", "submitted"]);
      expect(row?.statusHistory[1]).toMatchObject({ by: "alice", note: "Left a voicemail" });
      const cancelled = await alice.query(api.serviceRequests.requests.list, { status: "submitted" });
      expect(cancelled).toHaveLength(1);
    });

    test("Ann's late Completed can't override Ben's cancel, and Ben's late cancel can't undo Ann's Completed", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const { create, get, updateStatus, cancel } = api.serviceRequests.requests;
      const ben = t.withIdentity(who("alice")); // the creator, a member
      const ann = t.withIdentity(who("admin"));
      const history = async (id: Id<"serviceRequests">) =>
        (await ann.query(get, { id }))?.statusHistory.map((h) => `${h.status}:${h.by}`);

      // Both open the request at version 1; Ben cancels first.
      const first = await ben.mutation(create, form(acme));
      const seen = (await ann.query(get, { id: first }))!.statusHistory.length;
      await ben.mutation(cancel, { id: first, expectedRevision: seen, note: "Fixed it ourselves" });
      await expect(
        ann.mutation(updateStatus, { id: first, status: "completed", expectedRevision: seen, note: "Tech came out" }),
      ).rejects.toThrow(/changed this request while you had it open/);
      expect(await history(first)).toEqual(["submitted:alice", "cancelled:alice"]);
      // Having seen the cancel, Ann may still reopen it on purpose.
      await ann.mutation(updateStatus, { id: first, status: "completed", expectedRevision: seen + 1 });
      expect(await history(first)).toEqual(["submitted:alice", "cancelled:alice", "completed:admin"]);

      // Ann completes first; Ben's cancel from the same version is refused.
      const second = await ben.mutation(create, form(acme));
      await ann.mutation(updateStatus, { id: second, status: "completed", expectedRevision: 1 });
      const late = await ben.mutation(cancel, { id: second, expectedRevision: 1 }).catch((error: unknown) => error);
      expect((late as { data?: unknown }).data).toMatchObject({ code: "STALE", revision: 2 });
      expect(await history(second)).toEqual(["submitted:alice", "completed:admin"]);
    });

    test("status history stops growing at its cap with a plain message, and nothing is saved", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const { create, get, updateStatus } = api.serviceRequests.requests;
      const alice = t.withIdentity(who("alice"));
      const id = await alice.mutation(create, form(acme));
      // Fill the history to one below the cap directly, then take the last allowed step.
      await t.run(async (ctx) => {
        const row = (await ctx.db.get(id!))!;
        const filler = Array.from({ length: MAX_STATUS_HISTORY - 2 }, (_, i) => ({
          status: (i % 2 ? "contacted" : "scheduled") as "contacted" | "scheduled",
          at: Date.now(),
          by: "alice",
          note: "x".repeat(500),
        }));
        await ctx.db.patch(id!, { statusHistory: [...row.statusHistory, ...filler], status: filler.at(-1)!.status });
      });
      const before = (await alice.query(get, { id: id! }))!;
      const next = before.status === "contacted" ? "scheduled" : "contacted";
      await alice.mutation(updateStatus, { id: id!, status: next, expectedRevision: MAX_STATUS_HISTORY - 1 });
      const other = next === "contacted" ? "scheduled" : "contacted";
      await expect(
        alice.mutation(updateStatus, { id: id!, status: other, expectedRevision: MAX_STATUS_HISTORY }),
      ).rejects.toThrow(/too many status changes/);
      const after = (await alice.query(get, { id: id! }))!;
      expect(after.statusHistory).toHaveLength(MAX_STATUS_HISTORY);
      expect(after.status).toBe(next);
      // It can still be closed once, and then nobody can reopen it.
      await alice.mutation(updateStatus, { id: id!, status: "completed", expectedRevision: MAX_STATUS_HISTORY });
      await expect(
        t.withIdentity(who("owner")).mutation(updateStatus, {
          id: id!,
          status: "submitted",
          expectedRevision: MAX_STATUS_HISTORY + 1,
        }),
      ).rejects.toThrow(/too many status changes/);
      const closed = (await alice.query(get, { id: id! }))!;
      expect([closed.status, closed.statusHistory.length]).toEqual(["completed", MAX_STATUS_HISTORY + 1]);
    });

    test("a status that changed away and back still counts as changed", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const { create, get, updateStatus } = api.serviceRequests.requests;
      const alice = t.withIdentity(who("alice"));
      const admin = t.withIdentity(who("admin"));
      const id = await alice.mutation(create, form(acme));
      await alice.mutation(updateStatus, { id, status: "contacted", expectedRevision: 1 });
      // Owner's tab shows Contacted at version 2 while the admin moves it away and back.
      await admin.mutation(updateStatus, { id, status: "scheduled", expectedRevision: 2 });
      await admin.mutation(updateStatus, { id, status: "contacted", expectedRevision: 3, note: "Rescheduling" });
      expect((await alice.query(get, { id }))?.status).toBe("contacted");
      const owner = t.withIdentity(who("owner"));
      await expect(owner.mutation(updateStatus, { id, status: "cancelled", expectedRevision: 2 })).rejects.toThrow(
        /Nothing was saved/,
      );
      await expect(owner.mutation(api.serviceRequests.requests.cancel, { id, expectedRevision: 2 })).rejects.toThrow(
        /Nothing was saved/,
      );
      expect((await alice.query(get, { id }))?.statusHistory).toHaveLength(4);
    });

    test("tabs from before versions: the first change works, later ones ask for a reload", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const { create, get, updateStatus, cancel } = api.serviceRequests.requests;
      const alice = t.withIdentity(who("alice"));
      const owner = t.withIdentity(who("owner"));
      const id = await alice.mutation(create, form(acme));
      // Still at its first entry, so any tab that showed it saw this version.
      await owner.mutation(updateStatus, { id, status: "contacted" });
      await expect(alice.mutation(cancel, { id })).rejects.toThrow(/out of date.*Reload/);
      await expect(owner.mutation(updateStatus, { id, status: "scheduled" })).rejects.toThrow(/Reload the page/);
      const refused = await owner.mutation(updateStatus, { id, status: "scheduled" }).catch((error: unknown) => error);
      expect((refused as { data?: unknown }).data).toMatchObject({ code: "RELOAD" });
      expect((await alice.query(get, { id }))?.statusHistory.map((h) => h.status)).toEqual(["submitted", "contacted"]);
      await expect(owner.mutation(updateStatus, { id, status: "scheduled", expectedRevision: 1.5 })).rejects.toThrow(
        /Invalid request version/,
      );
    });

    test("a retry of a change that already landed succeeds once; a different change does not", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const { create, get, updateStatus, cancel } = api.serviceRequests.requests;
      const alice = t.withIdentity(who("alice"));
      const id = await alice.mutation(create, form(acme));
      const change = { id, status: "contacted" as const, note: " Left a voicemail ", expectedRevision: 1 };
      await alice.mutation(updateStatus, change);
      await alice.mutation(updateStatus, change); // the response was lost; the tab tries again
      const after = await alice.query(get, { id });
      expect(after?.statusHistory.map((h) => h.status)).toEqual(["submitted", "contacted"]);
      expect(after?.statusHistory[1].note).toBe("Left a voicemail");
      // Same version, but not the same change: someone else, another note, another status.
      await expect(t.withIdentity(who("admin")).mutation(updateStatus, change)).rejects.toThrow(/Nothing was saved/);
      await expect(alice.mutation(updateStatus, { ...change, note: "Different" })).rejects.toThrow(/Nothing was saved/);
      await expect(alice.mutation(cancel, { id, expectedRevision: 1 })).rejects.toThrow(/Nothing was saved/);
      // A replay still needs permission: Bob can't read success off Alice's change.
      await expect(t.withIdentity(who("bob")).mutation(updateStatus, change)).rejects.toThrow(/Nothing was saved/);
      expect((await alice.query(get, { id }))?.statusHistory).toHaveLength(2);
    });

    test("a thread link is kept only for the caller's own chat", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const threadId = await t.run(async (ctx) =>
        ctx.db.insert("threads", { userId: "bob", title: "Cooler", createdAt: 1, updatedAt: 1 }),
      );
      const aliceId = await t.withIdentity(who("alice")).mutation(api.serviceRequests.requests.create, { ...form(acme), threadId });
      expect((await t.withIdentity(who("alice")).query(api.serviceRequests.requests.get, { id: aliceId }))?.threadId).toBeUndefined();
      const id = await t.withIdentity(who("bob")).mutation(api.serviceRequests.requests.create, { ...form(acme), threadId });
      expect((await t.withIdentity(who("bob")).query(api.serviceRequests.requests.get, { id }))?.threadId).toBe(threadId);
    });
    test("a submission opened in one workspace is refused once the caller moved to another", async () => {
      const t = convexTest(schema, modules);
      const { acme, other } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const before = await alice.mutation(api.serviceRequests.requests.create, form(acme));
      // Alice opens the form in Acme; before her queued Submit arrives she is moved to Other Co.
      const queued = form(acme);
      await t.run(async (ctx) => {
        const seat = await ctx.db
          .query("memberships")
          .withIndex("by_user_status", (q) => q.eq("userId", "alice").eq("status", "active"))
          .first();
        await ctx.db.patch(seat!._id, { status: "removed" });
        await ctx.db.insert("memberships", {
          workspaceId: other,
          userId: "alice",
          email: "alice@example.com",
          role: "member",
          status: "active",
          createdAt: 2,
          updatedAt: 2,
        });
      });
      await expect(alice.mutation(api.serviceRequests.requests.create, queued)).rejects.toThrow(/workspace changed/i);
      expect(await t.withIdentity(who("outsider")).query(api.serviceRequests.requests.list, {})).toEqual([]);
      expect(await alice.query(api.serviceRequests.requests.list, {})).toEqual([]);
      expect((await t.withIdentity(who("bob")).query(api.serviceRequests.requests.list, {})).map((r) => r._id)).toEqual([
        before,
      ]);
      // List and status paths follow the row's workspace: the Acme request is gone for her.
      expect(await alice.query(api.serviceRequests.requests.get, { id: before })).toBeNull();
      await expect(
        alice.mutation(api.serviceRequests.requests.updateStatus, { id: before, status: "contacted" }),
      ).rejects.toThrow(/isn't here/);
      await expect(alice.mutation(api.serviceRequests.requests.cancel, { id: before })).rejects.toThrow(/isn't here/);
      // A form opened in her new workspace works.
      const fresh = await alice.mutation(api.serviceRequests.requests.create, form(other));
      expect((await alice.query(api.serviceRequests.requests.get, { id: fresh }))?.workspaceId).toBe(other);
    });

    test("a retried Submit with the form's key records one request", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const opened = form(acme, "retry-key-1");
      const first = await alice.mutation(api.serviceRequests.requests.create, opened);
      const retry = await alice.mutation(api.serviceRequests.requests.create, opened);
      expect(retry).toBe(first);
      expect(await alice.query(api.serviceRequests.requests.list, {})).toHaveLength(1);
      // Another form, or another person's form with the same key, is a new request.
      await alice.mutation(api.serviceRequests.requests.create, form(acme, "retry-key-2"));
      await t.withIdentity(who("bob")).mutation(api.serviceRequests.requests.create, opened);
      expect(await alice.query(api.serviceRequests.requests.list, {})).toHaveLength(3);
      await expect(alice.mutation(api.serviceRequests.requests.create, form(acme, "short"))).rejects.toThrow(
        /request identifier/,
      );
    });

    test("retries compare every normalized request field and the source chat", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const { create } = api.serviceRequests.requests;
      const threadId = await t.run((ctx) =>
        ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: 1, updatedAt: 1 }),
      );
      const base = { ...form(acme), threadId };
      const first = await alice.mutation(create, base);
      expect(
        await alice.mutation(create, {
          ...base,
          brand: " True ",
          model: " ",
          siteName: " ",
          company: { ...base.company, sourceLabel: "  ", name: " Bay Cold Service " },
        }),
      ).toBe(first);
      const companyChanges = [
        { name: "Other Co" },
        { slug: "other" },
        { source: "locator" as const },
        { phone: "4155550123" },
        { sourceLabel: "Other source" },
      ].map((change) => ({ company: { ...base.company, ...change } }));
      for (const change of [
        ...companyChanges,
        { equipment: "Oven" },
        { brand: "Blodgett" },
        { model: "42" },
        { problem: "Oven does not heat" },
        { urgency: "emergency" as const },
        { siteName: "North" },
        { zip: "94123" },
        { contactName: "Other contact" },
        { contactPhone: "4155550123" },
        { threadId: undefined },
      ]) {
        await expect(alice.mutation(create, { ...base, ...change })).rejects.toThrow(
          /already recorded with different details/,
        );
      }
      expect(await alice.query(api.serviceRequests.requests.list, {})).toHaveLength(1);
      expect(await alice.query(api.serviceRequests.requests.get, { id: first })).toMatchObject({
        urgency: "today",
        threadId,
      });
    });

    test("saved card replay survives new tabs and repeated jobs without merging unrelated cards", async () => {
      const t = convexTest(schema, modules);
      const { acme, other } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const bob = t.withIdentity(who("bob"));
      const { cardAttempt, createBound, list } = api.serviceRequests.requests;
      const newThread = () =>
        t.run((ctx) => ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: 1, updatedAt: 1 }));
      const card = {
        workspaceId: acme,
        expectedCreator: "alice",
        threadId: await newThread(),
        savedPhase: '["message",0]',
        source: "fes" as const,
        companyId: "bay-cold",
      };
      const latest = () => alice.query(cardAttempt, card);
      const openA = (await latest())!,
        openB = (await latest())!;
      expect(openB).toEqual(openA);
      expect(openA.receipt).toBe(false);
      const submit = (requestKey: string) => ({
        ...form(acme, requestKey),
        expectedCreator: "alice",
        threadId: card.threadId,
      });
      const [first, replay] = await Promise.all([
        alice.mutation(createBound, submit(openA.key)),
        alice.mutation(createBound, submit(openB.key)),
      ]);
      expect(replay).toBe(first);
      const reopened = (await latest())!;
      expect(reopened).toEqual({ receipt: true, key: openA.key });
      const repeatKey = nextServiceJobKey(reopened.key)!;
      expect(repeatKey).not.toBe(openA.key);
      await expect(alice.mutation(createBound, { ...submit(openB.key), urgency: "emergency" })).rejects.toThrow(
        /different details/,
      );
      const second = await alice.mutation(createBound, submit(repeatKey));
      expect(second).not.toBe(first);
      expect(await alice.mutation(createBound, submit(repeatKey))).toBe(second);
      expect(await latest()).toEqual({ receipt: true, key: repeatKey });
      // A late click from an older receipt replays job two, not a third job.
      expect(await alice.mutation(createBound, submit(nextServiceJobKey(openA.key)!))).toBe(second);
      for (const change of [
        { threadId: await newThread() },
        { savedPhase: '["other-message",0]' },
        { savedPhase: '["message",1]' },
        { companyId: "different" },
        { source: "locator" as const },
      ]) {
        const independent = await alice.query(cardAttempt, { ...card, ...change });
        expect(independent?.receipt).toBe(false);
        expect(independent?.key).not.toBe(openA.key);
      }
      expect(await bob.query(cardAttempt, card)).toBeNull();
      expect(await alice.query(cardAttempt, { ...card, workspaceId: other })).toBeNull();
      await expect(bob.mutation(createBound, submit(openA.key))).rejects.toThrow(/account changed/);
      await expect(bob.mutation(createBound, { ...submit(openA.key), expectedCreator: "bob" })).rejects.toThrow(
        /chat is no longer available/,
      );
      expect(await alice.query(list, {})).toHaveLength(2);
    });

    test("a rejected Submit can be fixed and resent with the same key", async () => {
      const t = convexTest(schema, modules);
      const { acme } = await seed(t);
      const alice = t.withIdentity(who("alice"));
      const opened = form(acme, "fix-and-resend");
      await expect(alice.mutation(api.serviceRequests.requests.create, { ...opened, zip: "9412" })).rejects.toThrow(/ZIP/);
      const id = await alice.mutation(api.serviceRequests.requests.create, opened);
      expect((await alice.query(api.serviceRequests.requests.get, { id }))?.zip).toBe("94122");
    });
  });
}
