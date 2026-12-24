/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import {
  ADMIN_READ_SHIPPED,
  decideThreadAccess,
  threadAudiencesEnabled,
  type ThreadCapability,
} from "./threadAccess";
import {
  MAX_ACTIVE_TEAMS_PER_MEMBER,
  addTeamMember,
  isTeamMember,
  removeTeamMember,
  teamIdsFor,
} from "./teams";

/* Slice 1 of docs/fes/workspaces-sharing-onboarding.md: the one thread
   access function. Two promises are pinned here:
   1. Zero behavior change. Existing threads (no workspaceId, no audience)
      answer exactly as before: the owner may do everything, nobody else
      anything, and share links work as they did.
   2. No cross-workspace access, even with the audience flag on. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

type T = ReturnType<typeof setup>;
function setup() {
  return convexTest(schema, modules);
}

const ALL: ThreadCapability[] = ["read", "post", "manage"];

async function seedCompany(
  t: T,
  name: string,
  people: Array<[userId: string, role: "owner" | "admin" | "member", status?: "active" | "removed"]>,
  kind: "company" | "platform" = "company",
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt: now,
      kind,
    });
    for (const [userId, role, status] of people) {
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@${name.toLowerCase().replace(/\W+/g, "")}.test`,
        role,
        status: status ?? "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return workspaceId;
  });
}

/** An existing production-shaped thread: none of the new fields. */
async function seedThread(
  t: T,
  userId: string,
  extra: Partial<{
    workspaceId: Id<"workspaces">;
    audience: "private" | "selected" | "team" | "workspace";
    teamId: Id<"teams">;
    incognito: boolean;
  }> = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: "Walk-in cooler quote",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      ...extra,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId,
      role: "user",
      content: "Price out a new evaporator fan motor",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId,
      role: "assistant",
      content: "Here are three options.",
      status: "complete",
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    return threadId;
  });
}

async function decide(t: T, threadId: Id<"threads">, userId: string, capability: ThreadCapability) {
  return await t.run(async (ctx) =>
    decideThreadAccess(ctx, await ctx.db.get(threadId), userId, capability),
  );
}

async function failure(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flags stay off by default", () => {
  test("audiences are off unless FES_THREAD_AUDIENCES is exactly on", () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", undefined as unknown as string);
    expect(threadAudiencesEnabled()).toBe(false);
    for (const value of ["", "On", "true", "1", "on "]) {
      vi.stubEnv("FES_THREAD_AUDIENCES", value);
      expect(threadAudiencesEnabled()).toBe(false);
    }
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    expect(threadAudiencesEnabled()).toBe(true);
  });

  test("admin read is not shipped", () => {
    expect(ADMIN_READ_SHIPPED).toBe(false);
  });
});

describe.each(["public", "invite_only"] as const)(
  "existing threads behave exactly as before (FES_ACCESS_MODE=%s)",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
    });

    async function world() {
      const t = setup();
      // Owner and a coworker in the same company, plus an outsider.
      await seedCompany(t, "Acme HVAC", [
        ["ann", "owner"],
        ["cat", "member"],
      ]);
      await seedCompany(t, "Beta Refrigeration", [["gus", "owner"]]);
      const threadId = await seedThread(t, "ann");
      return { t, threadId };
    }

    test("the owner reads messages, artifacts and the queue", async () => {
      const { t, threadId } = await world();
      const ann = t.withIdentity(as("ann"));
      const messages = await ann.query(api.messages.listForThread, { threadId });
      expect(messages.map((m: { content: string }) => m.content)).toEqual([
        "Price out a new evaporator fan motor",
        "Here are three options.",
      ]);
      expect(await ann.query(api.threads.getThreadArtifacts, { threadId })).toEqual({
        documents: [],
        visualizations: [],
      });
      expect(await ann.query(api.messageQueue.listForThread, { threadId })).toEqual([]);
    });

    test("the owner can still rename, pin and share", async () => {
      const { t, threadId } = await world();
      const ann = t.withIdentity(as("ann"));
      await ann.mutation(api.threads.updateThread, { threadId, title: "Fan motor" });
      await ann.mutation(api.threads.setPinned, { threadId, pinned: true });
      await ann.mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
      expect(await ann.query(api.agents.threadAgent, { threadId })).toBeNull();
      const { shareId } = await ann.mutation(api.threads.shareThread, { threadId });
      const row = await t.run(async (ctx) => ctx.db.get(threadId));
      expect(row?.title).toBe("Fan motor");
      expect(row?.pinnedAt).toBeTypeOf("number");
      expect(row?.shareId).toBe(shareId);
    });

    test.each(["cat", "gus", "user_david"])(
      "%s (coworker, outsider, platform admin) is refused everywhere",
      async (who) => {
        const { t, threadId } = await world();
        if (who === "user_david") {
          await seedCompany(t, "Roopairs", [["user_david", "owner"]], "platform");
        }
        const other = t.withIdentity(as(who));
        expect(await failure(other.query(api.messages.listForThread, { threadId }))).toContain(
          "Thread not found",
        );
        expect(await other.query(api.threads.getThreadArtifacts, { threadId })).toEqual({
          documents: [],
          visualizations: [],
        });
        expect(
          await failure(other.query(api.messageQueue.listForThread, { threadId })),
        ).toContain("Thread not found");
        expect(await other.query(api.agents.threadAgent, { threadId })).toBeNull();
        expect(
          await failure(other.mutation(api.agents.setThreadAgent, { threadId, agentKey: null })),
        ).toContain("Chat not found.");
        for (const call of [
          other.mutation(api.threads.updateThread, { threadId, title: "x" }),
          other.mutation(api.threads.setPinned, { threadId, pinned: true }),
          other.mutation(api.threads.shareThread, { threadId }),
          other.mutation(api.threads.unshareThread, { threadId }),
          other.mutation(api.threads.deleteThread, { threadId }),
        ]) {
          expect(await failure(call)).toContain("Thread not found");
        }
        const row = await t.run(async (ctx) => ctx.db.get(threadId));
        expect(row?.title).toBe("Walk-in cooler quote");
        expect(row?.shareId).toBeUndefined();
      },
    );

    test("the decision is owner only, whatever the flag says", async () => {
      for (const flag of ["off", "on"]) {
        vi.stubEnv("FES_THREAD_AUDIENCES", flag);
        const { t, threadId } = await world();
        for (const capability of ALL) {
          expect(await decide(t, threadId, "ann", capability)).toEqual({
            allowed: true,
            via: "owner",
          });
          for (const who of ["cat", "gus"]) {
            expect((await decide(t, threadId, who, capability)).allowed).toBe(false);
          }
        }
      }
    });

    test("share links stay as they are", async () => {
      const { t, threadId } = await world();
      const { shareId } = await t
        .withIdentity(as("ann"))
        .mutation(api.threads.shareThread, { threadId });
      // A member of another company with the link still sees it, as today.
      const shared = await t
        .withIdentity(as("gus"))
        .query(api.threads.getSharedThread, { shareId });
      expect(shared?.messages.map((m) => m.content)).toEqual([
        "Price out a new evaporator fan motor",
        "Here are three options.",
      ]);
      await t.withIdentity(as("ann")).mutation(api.threads.unshareThread, { threadId });
      expect(
        await t.withIdentity(as("gus")).query(api.threads.getSharedThread, { shareId }),
      ).toBeNull();
    });

    test("owner actions never stamp a workspace or audience on an old chat", async () => {
      const { t, threadId } = await world();
      const ann = t.withIdentity(as("ann"));
      await ann.mutation(api.threads.updateThread, { threadId, title: "Renamed" });
      await ann.mutation(api.threads.setPinned, { threadId, pinned: true });
      await ann.mutation(api.threads.shareThread, { threadId });
      const row = await t.run(async (ctx) => ctx.db.get(threadId));
      expect(row?.workspaceId).toBeUndefined();
      expect(row?.audience).toBeUndefined();
    });
  },
);

describe("cross-workspace access is denied", () => {
  async function world() {
    const t = setup();
    const acme = await seedCompany(t, "Acme HVAC", [
      ["ann", "owner"],
      ["bob", "admin"],
      ["cat", "member"],
      ["dee", "member", "removed"],
    ]);
    await seedCompany(t, "Beta Refrigeration", [
      ["gus", "owner"],
      ["hal", "admin"],
    ]);
    await seedCompany(t, "Roopairs", [["user_david", "owner"]], "platform");
    const workspaceChat = await seedThread(t, "ann", { workspaceId: acme, audience: "workspace" });
    const privateChat = await seedThread(t, "ann", { workspaceId: acme, audience: "private" });
    const unlabeled = await seedThread(t, "ann", { workspaceId: acme });
    const personal = await seedThread(t, "ann");
    const incognito = await seedThread(t, "ann", {
      workspaceId: acme,
      audience: "workspace",
      incognito: true,
    });
    return { t, acme, workspaceChat, privateChat, unlabeled, personal, incognito };
  }

  test("flag off: even a same-workspace member is refused a Workspace chat", async () => {
    const { t, workspaceChat } = await world();
    for (const who of ["bob", "cat"]) {
      expect(await decide(t, workspaceChat, who, "read")).toEqual({
        allowed: false,
        reason: "flag_off",
      });
      expect(
        await failure(t.withIdentity(as(who)).query(api.messages.listForThread, { threadId: workspaceChat })),
      ).toContain("Thread not found");
    }
  });

  describe("flag on", () => {
    beforeEach(() => {
      vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    });

    test.each(["gus", "hal", "user_david", "nobody"])(
      "%s outside the workspace is refused every capability",
      async (who) => {
        const { t, workspaceChat, privateChat, unlabeled } = await world();
        for (const threadId of [workspaceChat, privateChat, unlabeled]) {
          expect(await decide(t, threadId, who, "read")).toEqual({
            allowed: false,
            reason: "cross_workspace",
          });
          expect(await decide(t, threadId, who, "post")).toEqual({
            allowed: false,
            reason: "cross_workspace",
          });
          expect(await decide(t, threadId, who, "manage")).toEqual({
            allowed: false,
            reason: "not_owner",
          });
        }
        // In invite_only mode someone with no seat ("nobody") is stopped by
        // the membership gate before the thread check; either way, no data.
        const outsider = t.withIdentity(as(who));
        expect(
          await failure(outsider.query(api.messages.listForThread, { threadId: workspaceChat })),
        ).toMatch(/Thread not found|NOT_A_MEMBER|not a member/i);
        const artifacts = await outsider
          .query(api.threads.getThreadArtifacts, { threadId: workspaceChat })
          .catch(() => "refused");
        expect(["refused", JSON.stringify({ documents: [], visualizations: [] })]).toContain(
          typeof artifacts === "string" ? artifacts : JSON.stringify(artifacts),
        );
      },
    );

    test("a removed member is treated as outside", async () => {
      const { t, workspaceChat } = await world();
      expect(await decide(t, workspaceChat, "dee", "read")).toEqual({
        allowed: false,
        reason: "cross_workspace",
      });
    });

    test("a same-workspace member may only read a Workspace chat", async () => {
      const { t, workspaceChat } = await world();
      expect(await decide(t, workspaceChat, "cat", "read")).toEqual({
        allowed: true,
        via: "workspace",
      });
      expect(await decide(t, workspaceChat, "cat", "post")).toEqual({
        allowed: false,
        reason: "not_granted",
      });
      expect(await decide(t, workspaceChat, "cat", "manage")).toEqual({
        allowed: false,
        reason: "not_owner",
      });
    });

    test("private and unlabeled workspace chats stay closed, admins included", async () => {
      const { t, privateChat, unlabeled } = await world();
      for (const threadId of [privateChat, unlabeled]) {
        for (const who of ["bob", "cat"]) {
          expect(await decide(t, threadId, who, "read")).toEqual({
            allowed: false,
            reason: "not_granted",
          });
        }
      }
    });

    test("personal and incognito chats are never shared", async () => {
      const { t, personal, incognito } = await world();
      expect(await decide(t, personal, "cat", "read")).toEqual({
        allowed: false,
        reason: "personal",
      });
      expect(await decide(t, incognito, "cat", "read")).toEqual({
        allowed: false,
        reason: "not_shareable",
      });
    });

    test("a missing thread is not found", async () => {
      const { t } = await world();
      expect(await t.run(async (ctx) => decideThreadAccess(ctx, null, "ann", "read"))).toEqual({
        allowed: false,
        reason: "not_found",
      });
    });
  });
});

describe("adminReadAudit", () => {
  test("the table accepts an audit row and nothing writes one yet", async () => {
    const t = setup();
    const acme = await seedCompany(t, "Acme HVAC", [["ann", "owner"], ["bob", "admin"]]);
    const threadId = await seedThread(t, "ann", { workspaceId: acme });
    const rows = await t.run(async (ctx) => {
      const before = await ctx.db.query("adminReadAudit").collect();
      await ctx.db.insert("adminReadAudit", {
        workspaceId: acme,
        threadId,
        adminUserId: "bob",
        action: "open",
        at: 1,
        expiresAt: 2,
      });
      const byAdmin = await ctx.db
        .query("adminReadAudit")
        .withIndex("by_admin_thread", (q) => q.eq("adminUserId", "bob").eq("threadId", threadId))
        .collect();
      return { before: before.length, byAdmin: byAdmin.length };
    });
    expect(rows).toEqual({ before: 0, byAdmin: 1 });
  });
});

describe("teams", () => {
  async function world() {
    const t = setup();
    const acme = await seedCompany(t, "Acme HVAC", [
      ["ann", "owner"],
      ["bob", "admin"],
      ["cat", "member"],
      ["dee", "member", "removed"],
      ["eve", "member"],
    ]);
    const beta = await seedCompany(t, "Beta Refrigeration", [["gus", "owner"]]);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const team = (workspaceId: Id<"workspaces">, name: string, archivedAt?: number) =>
        ctx.db.insert("teams", {
          workspaceId,
          name,
          createdBy: "ann",
          createdAt: now,
          ...(archivedAt ? { archivedAt } : {}),
        });
      const install = await team(acme, "Install");
      const old = await team(acme, "Old crew", now);
      const betaTeam = await team(beta, "Beta service");
      const member = (teamId: Id<"teams">, workspaceId: Id<"workspaces">, userId: string, removedAt?: number) =>
        ctx.db.insert("teamMembers", {
          teamId,
          workspaceId,
          userId,
          active: !removedAt,
          addedBy: "ann",
          addedAt: now,
          ...(removedAt ? { removedAt } : {}),
        });
      await member(install, acme, "cat");
      await member(install, acme, "eve", now);
      await member(install, acme, "dee");
      // A bad row: an outsider listed on an Acme team. Their seat is in Beta.
      await member(install, acme, "gus");
      await member(old, acme, "cat");
      await member(betaTeam, beta, "gus");
      return { install, old, betaTeam };
    });
    const teamChat = await seedThread(t, "ann", {
      workspaceId: acme,
      audience: "team",
      teamId: ids.install,
    });
    // A chat pointing at another workspace's team must never open for anyone.
    const mismatched = await seedThread(t, "ann", {
      workspaceId: acme,
      audience: "team",
      teamId: ids.betaTeam,
    });
    return { t, acme, beta, ...ids, teamChat, mismatched };
  }

  test("teamIdsFor returns only active teams in the active workspace", async () => {
    const { t, acme, beta, install } = await world();
    const ask = (workspaceId: Id<"workspaces">, userId: string) =>
      t.run(async (ctx) => teamIdsFor(ctx, { workspaceId, userId }));
    expect(await ask(acme, "cat")).toEqual([install]);
    expect(await ask(acme, "eve")).toEqual([]); // removed from the team
    expect(await ask(acme, "dee")).toEqual([]); // seat removed
    expect(await ask(acme, "gus")).toEqual([]); // seat in another workspace
    expect(await ask(acme, "bob")).toEqual([]); // admin, but not on a team
    expect(await ask(beta, "cat")).toEqual([]); // not their workspace
  });

  test("isTeamMember needs an active row, an active team and an active seat there", async () => {
    const { t, install, old, betaTeam } = await world();
    const ask = (teamId: Id<"teams">, userId: string) =>
      t.run(async (ctx) => isTeamMember(ctx, { teamId, userId }));
    expect(await ask(install, "cat")).toBe(true);
    expect(await ask(old, "cat")).toBe(false);
    expect(await ask(betaTeam, "cat")).toBe(false);
    expect(await ask(install, "gus")).toBe(false);
    expect(await ask(install, "eve")).toBe(false);
    expect(await ask(install, "dee")).toBe(false);
    expect(await ask(betaTeam, "gus")).toBe(true);
  });

  test("flag off: a team member is refused a Team chat", async () => {
    const { t, teamChat } = await world();
    expect(await decide(t, teamChat, "cat", "read")).toEqual({ allowed: false, reason: "flag_off" });
  });

  describe("flag on", () => {
    beforeEach(() => {
      vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    });

    test("an active team member may only read a Team chat", async () => {
      const { t, teamChat } = await world();
      expect(await decide(t, teamChat, "cat", "read")).toEqual({ allowed: true, via: "team" });
      expect(await decide(t, teamChat, "cat", "post")).toEqual({
        allowed: false,
        reason: "not_granted",
      });
      const cat = t.withIdentity(as("cat"));
      const messages = await cat.query(api.messages.listForThread, { threadId: teamChat });
      expect(messages).toHaveLength(2);
      expect(
        await failure(cat.mutation(api.threads.updateThread, { threadId: teamChat, title: "x" })),
      ).toContain("Thread not found");
    });

    test("everyone else is refused a Team chat", async () => {
      const { t, teamChat } = await world();
      for (const who of ["bob", "eve"]) {
        expect(await decide(t, teamChat, who, "read")).toEqual({
          allowed: false,
          reason: "not_granted",
        });
      }
      for (const who of ["dee", "gus"]) {
        expect(await decide(t, teamChat, who, "read")).toEqual({
          allowed: false,
          reason: "cross_workspace",
        });
      }
    });

    test("a chat pointing at another workspace's team opens for nobody but the owner", async () => {
      const { t, mismatched } = await world();
      expect(await decide(t, mismatched, "gus", "read")).toEqual({
        allowed: false,
        reason: "cross_workspace",
      });
      expect(await decide(t, mismatched, "cat", "read")).toEqual({
        allowed: false,
        reason: "not_granted",
      });
      expect(await decide(t, mismatched, "ann", "read")).toEqual({ allowed: true, via: "owner" });
    });
  });
});

describe("team membership rows", () => {
  async function world() {
    const t = setup();
    const acme = await seedCompany(t, "Acme HVAC", [
      ["ann", "owner"],
      ["cat", "member"],
    ]);
    await seedCompany(t, "Beta Refrigeration", [["gus", "owner"]]);
    const makeTeams = (count: number, archived = false) =>
      t.run(async (ctx) => {
        const ids: Id<"teams">[] = [];
        for (let i = 0; i < count; i += 1) {
          ids.push(
            await ctx.db.insert("teams", {
              workspaceId: acme,
              name: `Crew ${i}`,
              createdBy: "ann",
              createdAt: i,
              ...(archived ? { archivedAt: 1 } : {}),
            }),
          );
        }
        return ids;
      });
    return { t, acme, makeTeams };
  }

  async function rowsFor(t: T, userId: string) {
    return await t.run(async (ctx) =>
      (await ctx.db.query("teamMembers").collect()).filter((row) => row.userId === userId),
    );
  }

  test("many removed memberships never crowd out an active one", async () => {
    const { t, acme, makeTeams } = await world();
    const old = await makeTeams(MAX_ACTIVE_TEAMS_PER_MEMBER + 70);
    const [current] = await makeTeams(1);
    await t.run(async (ctx) => {
      for (const teamId of old) {
        await addTeamMember(ctx, { teamId, userId: "cat", addedBy: "ann" });
        await removeTeamMember(ctx, { teamId, userId: "cat", removedBy: "ann" });
      }
      await addTeamMember(ctx, { teamId: current!, userId: "cat", addedBy: "ann" });
    });
    expect(
      await t.run(async (ctx) => teamIdsFor(ctx, { workspaceId: acme, userId: "cat" })),
    ).toEqual([current]);
    expect(
      await t.run(async (ctx) => isTeamMember(ctx, { teamId: current!, userId: "cat" })),
    ).toBe(true);
    expect(await t.run(async (ctx) => isTeamMember(ctx, { teamId: old[0]!, userId: "cat" }))).toBe(
      false,
    );
  });

  test("remove then re-add reuses the one row, and adding twice is a no-op", async () => {
    const { t, acme, makeTeams } = await world();
    const [teamId] = await makeTeams(1);
    const ids = await t.run(async (ctx) => {
      const first = await addTeamMember(ctx, { teamId: teamId!, userId: "cat", addedBy: "ann" });
      const again = await addTeamMember(ctx, { teamId: teamId!, userId: "cat", addedBy: "ann" });
      await removeTeamMember(ctx, { teamId: teamId!, userId: "cat", removedBy: "ann" });
      await removeTeamMember(ctx, { teamId: teamId!, userId: "cat", removedBy: "ann" });
      const removed = await isTeamMember(ctx, { teamId: teamId!, userId: "cat" });
      const back = await addTeamMember(ctx, { teamId: teamId!, userId: "cat", addedBy: "ann" });
      return { first, again, back, removed };
    });
    expect(ids.again).toBe(ids.first);
    expect(ids.back).toBe(ids.first);
    expect(ids.removed).toBe(false);
    const rows = await rowsFor(t, "cat");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.active).toBe(true);
    expect(rows[0]!.removedAt).toBeUndefined();
    expect(rows[0]!.removedBy).toBeUndefined();
    expect(
      await t.run(async (ctx) => teamIdsFor(ctx, { workspaceId: acme, userId: "cat" })),
    ).toEqual([teamId]);
  });

  test("the active-team cap holds, and removal frees a slot", async () => {
    const { t, makeTeams } = await world();
    const teams = await makeTeams(MAX_ACTIVE_TEAMS_PER_MEMBER + 1);
    const outcome = await t.run(async (ctx) => {
      for (const teamId of teams.slice(0, MAX_ACTIVE_TEAMS_PER_MEMBER)) {
        await addTeamMember(ctx, { teamId, userId: "cat", addedBy: "ann" });
      }
      const last = teams[MAX_ACTIVE_TEAMS_PER_MEMBER]!;
      const over = await failureCode(addTeamMember(ctx, { teamId: last, userId: "cat", addedBy: "ann" }));
      await removeTeamMember(ctx, { teamId: teams[0]!, userId: "cat", removedBy: "ann" });
      const after = await failureCode(addTeamMember(ctx, { teamId: last, userId: "cat", addedBy: "ann" }));
      return { over, after };
    });
    expect(outcome).toEqual({ over: "TEAM_LIMIT", after: null });
  });

  test("only active seats in the team's workspace can be added, and not to archived teams", async () => {
    const { t, makeTeams } = await world();
    const [teamId] = await makeTeams(1);
    const [archived] = await makeTeams(1, true);
    const codes = await t.run(async (ctx) => ({
      outsider: await failureCode(addTeamMember(ctx, { teamId: teamId!, userId: "gus", addedBy: "ann" })),
      nobody: await failureCode(addTeamMember(ctx, { teamId: teamId!, userId: "nobody", addedBy: "ann" })),
      archived: await failureCode(addTeamMember(ctx, { teamId: archived!, userId: "cat", addedBy: "ann" })),
    }));
    expect(codes).toEqual({
      outsider: "NOT_IN_WORKSPACE",
      nobody: "NOT_IN_WORKSPACE",
      archived: "TEAM_NOT_FOUND",
    });
    expect(await rowsFor(t, "gus")).toHaveLength(0);
  });
});

async function failureCode(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data;
    return data?.code ?? `UNCODED: ${(error as Error).message}`;
  }
}
