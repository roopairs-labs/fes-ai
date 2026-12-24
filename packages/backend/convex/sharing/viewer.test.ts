/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { addTeamMember, isTeamMember, teamIdsFor } from "./teams";

/* Review fixes (GPT-6.2 on 1fc9b46): what a non-owner reader receives, the
   attachment download route, legacy /visual tokens, team grants on seat
   removal, the queue staying owner only, and incognito share links. */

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

async function failure(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

async function world() {
  const t = setup();
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    const acme = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: now,
      kind: "company",
    });
    const beta = await ctx.db.insert("workspaces", {
      name: "Beta Refrigeration",
      ownerUserId: "gus",
      createdAt: now,
      kind: "company",
    });
    const seats: Record<string, Id<"memberships">> = {};
    for (const [workspaceId, userId, role] of [
      [acme, "ann", "owner"],
      [acme, "bob", "admin"],
      [acme, "cat", "member"],
      [beta, "gus", "owner"],
    ] as const) {
      seats[userId] = await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    const storageId = await ctx.storage.store(
      new Blob(["unit,qty\nfan motor,2\n"], { type: "text/csv" }),
    );
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler quote",
      createdAt: now,
      updatedAt: now,
      workspaceId: acme,
      audience: "workspace",
    });
    const userMessage = await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "user",
      content: "Price these out",
      createdAt: now,
      updatedAt: now,
      attachments: [
        {
          id: "att_1",
          name: "parts.csv",
          size: 22,
          type: "text/csv",
          storageId,
          text: "unit,qty fan motor,2",
        },
        { id: "att_2", name: "inline.png", size: 3, type: "image/png", data: "AAAA" },
      ],
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "assistant",
      content: "Here are three options.",
      status: "complete",
      model: "secret-tier",
      usageCost: 0.42,
      outputTokens: 900,
      phases: [{ kind: "search", sources: 1, query: "internal chain of thought" }],
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    await ctx.db.insert("htmlArtifacts", {
      threadId,
      userId: "ann",
      kind: "full",
      title: "Options chart",
      content: "<p>chart</p>",
      status: "complete",
      shortId: "legacyvisual1",
      updatedAt: now,
    });
    return { acme, beta, seats, storageId, threadId, userMessage };
  });
  return { t, ...seeded };
}

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("reader payload", () => {
  test("the owner payload is unchanged", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    const messages = (await t
      .withIdentity(as("ann"))
      .query(api.messages.listForThread, { threadId })) as Array<Record<string, any>>;
    expect(messages[0]!.attachments[0].url).toMatch(/^http/);
    expect(messages[1]!.phases).toHaveLength(1);
    expect(messages[1]!.model).toBe("secret-tier");
    expect("viewer" in messages[0]!).toBe(false);
  });

  test("a reader gets text and attachment names only", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId, storageId } = await world();
    const messages = await t.withIdentity(as("cat")).query(api.messages.listForThread, { threadId });
    expect(messages).toEqual([
      {
        id: expect.any(String),
        role: "user",
        content: "Price these out",
        createdAt: expect.any(Number),
        attachments: [
          { id: "att_1", name: "parts.csv", size: 22, type: "text/csv", downloadable: true },
          { id: "att_2", name: "inline.png", size: 3, type: "image/png", downloadable: false },
        ],
        viewer: true,
      },
      {
        id: expect.any(String),
        role: "assistant",
        content: "Here are three options.",
        createdAt: expect.any(Number),
        status: "complete",
        attachments: [],
        viewer: true,
      },
    ]);
    expect("status" in messages[0]!).toBe(false);
    const wire = JSON.stringify(messages);
    for (const leak of ["http", storageId, "AAAA", "chain of thought", "secret-tier", "fan motor,2"]) {
      expect(wire).not.toContain(leak);
    }
  });

  test("a reader never gets the legacy /visual token; the owner still does", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    const reader = await t.withIdentity(as("cat")).query(api.threads.getThreadArtifacts, { threadId });
    expect(reader.visualizations).toEqual([
      expect.objectContaining({ title: "Options chart", shortId: null }),
    ]);
    const owner = await t.withIdentity(as("ann")).query(api.threads.getThreadArtifacts, { threadId });
    expect(owner.visualizations[0]!.shortId).toBe("legacyvisual1");
  });

  test("a reader is refused the queue, which stays owner only", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    expect(
      await failure(t.withIdentity(as("cat")).query(api.messageQueue.listForThread, { threadId })),
    ).toContain("Thread not found");
    expect(await t.withIdentity(as("ann")).query(api.messageQueue.listForThread, { threadId })).toEqual([]);
  });
});

describe("attachment download route", () => {
  const path = (messageId: string, attachmentId = "att_1") =>
    `/sharing/attachment?messageId=${messageId}&attachmentId=${attachmentId}`;

  test("closed while the flag is off, owner included", async () => {
    const { t, userMessage } = await world();
    for (const who of ["ann", "cat"]) {
      const response = await t.withIdentity(as(who)).fetch(path(userMessage));
      expect(response.status).toBe(404);
    }
  });

  test("flag on: a reader downloads with no-store; outsiders and bad ids get 404", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, userMessage } = await world();
    const ok = await t.withIdentity(as("cat")).fetch(path(userMessage));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("unit,qty\nfan motor,2\n");
    expect(ok.headers.get("Cache-Control")).toContain("no-store");
    expect(ok.headers.get("Content-Disposition")).toContain("attachment;");
    expect(ok.headers.get("X-Content-Type-Options")).toBe("nosniff");
    for (const [who, url] of [
      ["gus", path(userMessage)],
      ["cat", path(userMessage, "att_2")],
      ["cat", path(userMessage, "nope")],
      ["cat", path("not-an-id")],
    ] as const) {
      expect((await t.withIdentity(as(who)).fetch(url)).status).toBe(404);
    }
  });

  test("access is re-checked on every request: removal ends downloads at once", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, userMessage, seats } = await world();
    expect((await t.withIdentity(as("cat")).fetch(path(userMessage))).status).toBe(200);
    await t.run(async (ctx) => ctx.db.patch(seats.cat!, { status: "removed" }));
    // invite_only: the membership gate answers 403 first; public: the thread check, 404.
    expect([403, 404]).toContain((await t.withIdentity(as("cat")).fetch(path(userMessage))).status);
  });

  test("the preflight answers without credentials", async () => {
    const { t } = await world();
    const response = await t.fetch("/sharing/attachment", { method: "OPTIONS" });
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });
});

describe("seat removal ends team grants", () => {
  test("removing a member deactivates their team rows; rejoining restores none", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const { t, acme, seats } = await world();
    const teamId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", {
        workspaceId: acme,
        name: "Install",
        createdBy: "ann",
        createdAt: 1,
      });
      await addTeamMember(ctx, { teamId: id, userId: "cat", addedBy: "ann" });
      return id;
    });
    await t.withIdentity(as("bob")).mutation(api.membership.members.remove, {
      membershipId: seats.cat!,
    });
    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("teamMembers")
        .withIndex("by_team_user", (q) => q.eq("teamId", teamId).eq("userId", "cat"))
        .collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ active: false, removedBy: "bob" });
    // Rejoin: the seat comes back active (as activateSeat does for a prior row).
    await t.run(async (ctx) => ctx.db.patch(seats.cat!, { status: "active" }));
    expect(await t.run(async (ctx) => teamIdsFor(ctx, { workspaceId: acme, userId: "cat" }))).toEqual([]);
    expect(await t.run(async (ctx) => isTeamMember(ctx, { teamId, userId: "cat" }))).toBe(false);
  });
});

describe("legacy share links", () => {
  test("an incognito chat cannot get a public link", async () => {
    const { t } = await world();
    const threadId = await t.run(async (ctx) =>
      ctx.db.insert("threads", {
        userId: "ann",
        title: "Scratch",
        createdAt: 1,
        updatedAt: 1,
        incognito: true,
      }),
    );
    expect(
      await failure(t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId })),
    ).toContain("You cannot share an incognito chat.");
    expect((await t.run(async (ctx) => ctx.db.get(threadId)))?.shareId).toBeUndefined();
  });
});
