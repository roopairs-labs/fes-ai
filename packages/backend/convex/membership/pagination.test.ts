/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { ADMIN_WORKSPACE_PAGE_MAX, MEMBER_COUNT_CAP } from "./admin";
import { clampSearchTerms } from "../searchTerms";

/* Paginated list views (docs/fes/convex-standard.md R1): every page boundary
   and cursor, more rows than a page, and the access isolation each list had
   before it was paginated (another user or workspace sees nothing). */

const modules = import.meta.glob("/convex/**/*.ts");

const ISSUER = "https://test.fes.ai";
function person(subject: string, email: string) {
  return {
    subject,
    issuer: ISSUER,
    tokenIdentifier: `${ISSUER}|${subject}`,
    email,
    emailVerified: true,
    name: subject,
  };
}

const DAVID = person("user_david", "david@roopairs.com");
const ANN = person("ann", "ann@acme.test");
const CAT = person("cat", "cat@acme.test");
const GUS = person("gus", "gus@beta.test");
const STRANGER = person("zed", "zed@elsewhere.test");

type T = ReturnType<typeof setup>;

function setup() {
  return convexTest(schema, modules);
}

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

const page = (numItems: number, cursor: string | null = null) => ({
  paginationOpts: { numItems, cursor },
});

async function seedCompany(
  t: T,
  name: string,
  people: Array<[string, string, "owner" | "admin" | "member"]>,
  createdAt = Date.now(),
) {
  return await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt,
      kind: "company",
    });
    for (const [userId, email, role] of people) {
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email,
        role,
        status: "active",
        createdAt,
        updatedAt: createdAt,
      });
    }
    return workspaceId;
  });
}

const BASE = Date.UTC(2026, 11, 1);

/** `count` threads for `userId`, thread i last active at BASE + i minutes. */
async function seedThreads(
  t: T,
  userId: string,
  count: number,
  extra: (i: number) => Record<string, unknown> = () => ({}),
) {
  return await t.run(async (ctx) => {
    const ids: Id<"threads">[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(
        await ctx.db.insert("threads", {
          userId,
          title: `${userId} thread ${i}`,
          createdAt: BASE + i * 60_000,
          updatedAt: BASE + i * 60_000,
          ...extra(i),
        }),
      );
    }
    return ids;
  });
}

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com");
  vi.stubEnv("SITE_URL", "https://beta.fes.test");
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sidebar: threads.listPage", () => {
  test("pages newest first across cursors with no gaps or repeats", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    await seedThreads(t, "ann", 25);
    const asAnn = t.withIdentity(ANN);

    const first = await asAnn.query(api.threads.listPage, page(10));
    expect(first.page).toHaveLength(10);
    expect(first.isDone).toBe(false);
    expect(first.page[0]!.title).toBe("ann thread 24");
    expect(first.page[9]!.title).toBe("ann thread 15");

    const second = await asAnn.query(api.threads.listPage, page(10, first.continueCursor));
    expect(second.page.map((x: { title: string }) => x.title)).toEqual(
      Array.from({ length: 10 }, (_, i) => `ann thread ${14 - i}`),
    );
    expect(second.isDone).toBe(false);

    const third = await asAnn.query(api.threads.listPage, page(10, second.continueCursor));
    expect(third.page).toHaveLength(5);
    expect(third.isDone).toBe(true);
    expect(third.page[4]!.title).toBe("ann thread 0");

    const all = [...first.page, ...second.page, ...third.page].map((x: { id: string }) => x.id);
    expect(new Set(all).size).toBe(25);
    const updated = [...first.page, ...second.page, ...third.page].map(
      (x: { updatedAt: number }) => x.updatedAt,
    );
    expect(updated).toEqual([...updated].sort((a, b) => b - a));
  });

  test("incognito threads never surface, and the cursor still moves past them", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    // Threads 0, 3, 6 and 9 are incognito.
    await seedThreads(t, "ann", 12, (i) => (i % 3 === 0 ? { incognito: true } : {}));
    const asAnn = t.withIdentity(ANN);

    const seen: string[] = [];
    let cursor: string | null = null;
    let done = false;
    let pages = 0;
    while (!done) {
      const result: { page: { title: string }[]; isDone: boolean; continueCursor: string } =
        await asAnn.query(api.threads.listPage, page(4, cursor));
      seen.push(...result.page.map((x) => x.title));
      cursor = result.continueCursor;
      done = result.isDone;
      pages += 1;
      expect(pages).toBeLessThan(10);
    }
    expect(seen).toEqual([11, 10, 8, 7, 5, 4, 2, 1].map((i) => `ann thread ${i}`));
  });

  test("another user in the same workspace, another workspace, and a stranger see none of it", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    await seedCompany(t, "Beta Refrigeration", [["gus", "gus@beta.test", "owner"]]);
    await seedThreads(t, "ann", 30);
    await seedThreads(t, "cat", 2);

    const asCat = await t.withIdentity(CAT).query(api.threads.listPage, page(50));
    expect(asCat.page.map((x: { title: string }) => x.title)).toEqual(["cat thread 1", "cat thread 0"]);
    expect(asCat.isDone).toBe(true);

    const asGus = await t.withIdentity(GUS).query(api.threads.listPage, page(50));
    expect(asGus.page).toEqual([]);
    expect(asGus.isDone).toBe(true);

    expect(await code(t.withIdentity(STRANGER).query(api.threads.listPage, page(50)))).toBe(
      "NOT_A_MEMBER",
    );
    expect(await code(t.query(api.threads.listPage, page(50)))).toBe("NOT_SIGNED_IN");
  });

  test("a cursor from one user's list reads nothing of theirs for another user", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    await seedThreads(t, "ann", 15);
    const first = await t.withIdentity(ANN).query(api.threads.listPage, page(5));
    const replayed = await t
      .withIdentity(CAT)
      .query(api.threads.listPage, page(5, first.continueCursor));
    expect(replayed.page).toEqual([]);
  });
});

describe("sidebar companions", () => {
  test("pinned threads come back whatever page they sit on, and only the owner's", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    // Threads 0 and 1 (the oldest, far past a 10-row first page) are pinned.
    await seedThreads(t, "ann", 40, (i) => (i < 2 ? { pinnedAt: BASE + 100 + i } : {}));
    await seedThreads(t, "cat", 1, () => ({ pinnedAt: BASE }));
    // An incognito pinned row never shows.
    await seedThreads(t, "ann", 1, () => ({ pinnedAt: BASE + 999, incognito: true }));

    const first = await t.withIdentity(ANN).query(api.threads.listPage, page(10));
    expect(first.page.some((x: { pinnedAt: number | null }) => x.pinnedAt !== null)).toBe(false);

    const pinned = await t.withIdentity(ANN).query(api.threads.listPinnedForCurrentUser, {});
    expect(pinned.map((x: { title: string }) => x.title)).toEqual(["ann thread 1", "ann thread 0"]);

    const catPinned = await t.withIdentity(CAT).query(api.threads.listPinnedForCurrentUser, {});
    expect(catPinned.map((x: { title: string }) => x.title)).toEqual(["cat thread 0"]);

    expect(await code(t.withIdentity(STRANGER).query(api.threads.listPinnedForCurrentUser, {}))).toBe(
      "NOT_A_MEMBER",
    );
  });

  test("getForCurrentUser returns the caller's thread and null for anyone else's", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const [annThread] = await seedThreads(t, "ann", 1);
    const [hidden] = await seedThreads(t, "ann", 1, () => ({ incognito: true }));

    const mine = await t.withIdentity(ANN).query(api.threads.getForCurrentUser, { threadId: annThread! });
    expect(mine?.title).toBe("ann thread 0");
    expect(await t.withIdentity(ANN).query(api.threads.getForCurrentUser, { threadId: hidden! })).toBeNull();
    expect(await t.withIdentity(CAT).query(api.threads.getForCurrentUser, { threadId: annThread! })).toBeNull();
    expect(
      await code(t.withIdentity(STRANGER).query(api.threads.getForCurrentUser, { threadId: annThread! })),
    ).toBe("NOT_A_MEMBER");
    // From the /thread/<id> URL: none of these throw; each is simply not found.
    const deleted = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", { userId: "ann", title: "gone", createdAt: BASE, updatedAt: BASE });
      await ctx.db.delete(id);
      return id;
    });
    for (const threadId of ["typo", annThread!.slice(0, -3), deleted, ""]) {
      expect(await t.withIdentity(ANN).query(api.threads.getForCurrentUser, { threadId })).toBeNull();
    }

    // existsForCurrentUser decides the not-found pane: incognito is the
    // caller's own chat (exists), everything else above is not.
    const exists = (who: typeof ANN, threadId: string) =>
      t.withIdentity(who).query(api.threads.existsForCurrentUser, { threadId });
    expect(await exists(ANN, annThread!)).toBe(true);
    expect(await exists(ANN, hidden!)).toBe(true);
    expect(await exists(CAT, annThread!)).toBe(false);
    expect(await exists(CAT, hidden!)).toBe(false);
    for (const threadId of ["typo", annThread!.slice(0, -3), deleted, ""]) {
      expect(await exists(ANN, threadId)).toBe(false);
    }
  });

  test("runningThreadIds reads only the recent updatedAt range, and only the caller's", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const now = Date.now();
    const ids = await t.run(async (ctx) => {
      const make = async (userId: string, updatedAt: number, status: "streaming" | "complete") => {
        const threadId = await ctx.db.insert("threads", {
          userId,
          title: "t",
          createdAt: updatedAt,
          updatedAt,
        });
        await ctx.db.insert("messages", {
          threadId,
          userId,
          role: "assistant",
          content: "",
          status,
          createdAt: updatedAt,
          updatedAt,
        });
        return threadId;
      };
      return {
        live: await make("ann", now - 60_000, "streaming"),
        done: await make("ann", now - 60_000, "complete"),
        // Still "streaming" but quiet for an hour: a dead turn, outside the window.
        stale: await make("ann", now - 60 * 60_000, "streaming"),
        catLive: await make("cat", now - 60_000, "streaming"),
      };
    });

    expect(await t.withIdentity(ANN).query(api.threads.runningThreadIds, {})).toEqual([ids.live]);
    expect(await t.withIdentity(CAT).query(api.threads.runningThreadIds, {})).toEqual([ids.catLive]);
    expect(await code(t.withIdentity(STRANGER).query(api.threads.runningThreadIds, {}))).toBe(
      "NOT_A_MEMBER",
    );
  });
});

describe("thread view: messages.listPage", () => {
  async function seedMessages(t: T, threadId: Id<"threads">, userId: string, count: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i += 1) {
        await ctx.db.insert("messages", {
          threadId,
          userId,
          role: i % 2 === 0 ? "user" : "assistant",
          content: `message ${i}`,
          status: i % 2 === 0 ? undefined : "complete",
          createdAt: BASE + i * 1000,
          updatedAt: BASE + i * 1000,
        });
      }
    });
  }

  test("newest page first; older pages follow the cursor and reverse into reading order", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const [threadId] = await seedThreads(t, "ann", 1);
    await seedMessages(t, threadId!, "ann", 23);
    const asAnn = t.withIdentity(ANN);

    const newest = await asAnn.query(api.messages.listPage, { threadId: threadId!, ...page(10) });
    expect(newest.page.map((m: { content: string }) => m.content)).toEqual(
      Array.from({ length: 10 }, (_, i) => `message ${22 - i}`),
    );
    expect(newest.isDone).toBe(false);

    const older = await asAnn.query(api.messages.listPage, {
      threadId: threadId!,
      ...page(10, newest.continueCursor),
    });
    expect(older.page[0]!.content).toBe("message 12");
    expect(older.page[9]!.content).toBe("message 3");
    expect(older.isDone).toBe(false);

    const oldest = await asAnn.query(api.messages.listPage, {
      threadId: threadId!,
      ...page(10, older.continueCursor),
    });
    expect(oldest.page.map((m: { content: string }) => m.content)).toEqual([
      "message 2",
      "message 1",
      "message 0",
    ]);
    expect(oldest.isDone).toBe(true);

    const readingOrder = [...newest.page, ...older.page, ...oldest.page]
      .reverse()
      .map((m: { content: string }) => m.content);
    expect(readingOrder).toEqual(Array.from({ length: 23 }, (_, i) => `message ${i}`));
  });

  test("a thread is unreadable to another user, another workspace and a stranger", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    await seedCompany(t, "Beta Refrigeration", [["gus", "gus@beta.test", "owner"]]);
    const [threadId] = await seedThreads(t, "ann", 1);
    await seedMessages(t, threadId!, "ann", 12);
    const args = { threadId: threadId!, ...page(5) };

    expect(await code(t.withIdentity(CAT).query(api.messages.listPage, args))).toBe(
      "UNCODED: Thread not found",
    );
    expect(await code(t.withIdentity(GUS).query(api.messages.listPage, args))).toBe(
      "UNCODED: Thread not found",
    );
    expect(await code(t.withIdentity(STRANGER).query(api.messages.listPage, args))).toBe(
      "NOT_A_MEMBER",
    );
    expect(await code(t.query(api.messages.listPage, args))).toBe("NOT_SIGNED_IN");

    // A cursor minted on Ann's thread does not open it for Cat either.
    const first = await t.withIdentity(ANN).query(api.messages.listPage, args);
    expect(
      await code(
        t.withIdentity(CAT).query(api.messages.listPage, {
          threadId: threadId!,
          ...page(5, first.continueCursor),
        }),
      ),
    ).toBe("UNCODED: Thread not found");
  });
});

describe("usage: messages.recentUsage", () => {
  test("skips unbilled rows without a query filter and stays per user", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const [threadId] = await seedThreads(t, "ann", 1);
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i += 1) {
        await ctx.db.insert("messages", {
          threadId: threadId!,
          userId: "ann",
          role: "assistant",
          content: `reply ${i}`,
          status: "complete",
          createdAt: BASE + i * 1000,
          updatedAt: BASE + i * 1000,
          // Every third reply carries no usage at all.
          ...(i % 3 === 0 ? {} : { usageCost: 0.01 }),
        });
      }
    });

    const rows = await t.withIdentity(ANN).query(api.messages.recentUsage, { limit: 4 });
    expect(rows).toHaveLength(4);
    expect(rows.map((r: { createdAt: number }) => r.createdAt)).toEqual(
      [11, 10, 8, 7].map((i) => BASE + i * 1000),
    );
    expect(await t.withIdentity(CAT).query(api.messages.recentUsage, { limit: 4 })).toEqual([]);
  });
});

describe("admin: membership.admin.listWorkspacesPage", () => {
  test("pages workspaces newest first with a capped page size", async () => {
    const t = setup();
    for (let i = 0; i < 7; i += 1) {
      await seedCompany(t, `Company ${i}`, [[`owner${i}`, `owner${i}@co${i}.test`, "owner"]], BASE + i);
    }
    const asDavid = t.withIdentity(DAVID);

    const first = await asDavid.query(api.membership.admin.listWorkspacesPage, page(3));
    expect(first.page.map((w: { name: string }) => w.name)).toEqual(["Company 6", "Company 5", "Company 4"]);
    expect(first.isDone).toBe(false);
    const second = await asDavid.query(api.membership.admin.listWorkspacesPage, page(3, first.continueCursor));
    expect(second.page.map((w: { name: string }) => w.name)).toEqual(["Company 3", "Company 2", "Company 1"]);
    const third = await asDavid.query(api.membership.admin.listWorkspacesPage, page(3, second.continueCursor));
    expect(third.page.map((w: { name: string }) => w.name)).toEqual(["Company 0"]);
    expect(third.isDone).toBe(true);
    expect(third.page[0]).toMatchObject({ ownerEmail: "owner0@co0.test", memberCount: 1, memberCountCapped: false });

    for (let i = 7; i < ADMIN_WORKSPACE_PAGE_MAX + 5; i += 1) {
      await seedCompany(t, `Company ${i}`, [[`owner${i}`, `owner${i}@co${i}.test`, "owner"]], BASE + i);
    }
    const huge = await asDavid.query(api.membership.admin.listWorkspacesPage, page(500));
    expect(huge.page).toHaveLength(ADMIN_WORKSPACE_PAGE_MAX);
    expect(huge.isDone).toBe(false);
  });

  test("member count is bounded and the owner is found past the counted rows", async () => {
    const t = setup();
    const workspaceId = await seedCompany(t, "Big Co", [["boss", "boss@big.test", "member"]]);
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < MEMBER_COUNT_CAP + 5; i += 1) {
        await ctx.db.insert("memberships", {
          workspaceId,
          userId: `seat${i}`,
          email: `seat${i}@big.test`,
          role: "member",
          status: i < 3 ? "removed" : "active",
          createdAt: now,
          updatedAt: now,
        });
      }
      // The owner seat lands last, after every counted row.
      await ctx.db.insert("memberships", {
        workspaceId,
        userId: "boss2",
        email: "boss2@big.test",
        role: "owner",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    });
    const small = await seedCompany(t, "Small Co", [
      ["sue", "sue@small.test", "owner"],
      ["sam", "sam@small.test", "member"],
    ]);

    const result = await t.withIdentity(DAVID).query(api.membership.admin.listWorkspacesPage, page(10));
    const big = result.page.find((w: { name: string }) => w.name === "Big Co");
    expect(big).toMatchObject({
      memberCount: MEMBER_COUNT_CAP,
      memberCountCapped: true,
      ownerEmail: "boss2@big.test",
    });
    const smallRow = result.page.find((w: { workspaceId: string }) => w.workspaceId === small);
    expect(smallRow).toMatchObject({ memberCount: 2, memberCountCapped: false, ownerEmail: "sue@small.test" });
  });

  test("only platform admins can list, on any page", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    expect(await code(t.withIdentity(ANN).query(api.membership.admin.listWorkspacesPage, page(10)))).toBe(
      "FORBIDDEN",
    );
    expect(await code(t.withIdentity(STRANGER).query(api.membership.admin.listWorkspacesPage, page(10)))).toBe(
      "FORBIDDEN",
    );
    const first = await t.withIdentity(DAVID).query(api.membership.admin.listWorkspacesPage, page(1));
    expect(
      await code(t.withIdentity(ANN).query(api.membership.admin.listWorkspacesPage, page(1, first.continueCursor))),
    ).toBe("FORBIDDEN");
  });
});

describe("thread mutations read only the rows they need", () => {
  async function seedTurns(t: T) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Seeded",
        titleStatus: "ready",
        createdAt: BASE,
        updatedAt: BASE,
      });
      const insert = (role: "user" | "assistant", content: string, at: number) =>
        ctx.db.insert("messages", {
          threadId,
          userId: "ann",
          role,
          content,
          status: role === "assistant" ? "complete" : undefined,
          createdAt: at,
          updatedAt: at,
        });
      // A send writes the user row and its assistant placeholder with the
      // same timestamp, in that order.
      const u1 = await insert("user", "first question", BASE);
      const a1 = await insert("assistant", "first answer", BASE);
      const u2 = await insert("user", "second question", BASE + 1000);
      const a2 = await insert("assistant", "second answer", BASE + 1000);
      const u3 = await insert("user", "unanswered", BASE + 2000);
      return { threadId, u1, a1, u2, a2, u3 };
    });
  }

  function setupWithStreaming() {
    vi.useFakeTimers();
    const t = setup();
    streaming.register(t);
    return t;
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  test("retry finds the assistant row right after its user message, sharing its timestamp", async () => {
    const t = setupWithStreaming();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const ids = await seedTurns(t);
    const asAnn = t.withIdentity(ANN);

    const first = await asAnn.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: ids.threadId,
      userMessageId: ids.u1,
    });
    expect(first.assistantId).toBe(ids.a1);
    const second = await asAnn.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: ids.threadId,
      userMessageId: ids.u2,
    });
    expect(second.assistantId).toBe(ids.a2);
    const rows = await t.run(async (ctx) => ({
      a1: await ctx.db.get(ids.a1),
      a2: await ctx.db.get(ids.a2),
    }));
    expect(rows.a1?.status).toBe("streaming");
    expect(rows.a2?.status).toBe("streaming");

    // No reply after the last user message: a fresh assistant row is added.
    const third = await asAnn.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: ids.threadId,
      userMessageId: ids.u3,
    });
    expect([ids.a1, ids.a2]).not.toContain(third.assistantId);
    const fresh = await t.run(async (ctx) => await ctx.db.get(third.assistantId));
    expect(fresh).toMatchObject({ role: "assistant", userId: "ann", threadId: ids.threadId });
  });

  test("editing renames the thread only when it is the first user message", async () => {
    const t = setupWithStreaming();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const ids = await seedTurns(t);
    const asAnn = t.withIdentity(ANN);

    await asAnn.mutation(api.messages.updateUserMessage, {
      threadId: ids.threadId,
      messageId: ids.u2,
      content: "second question, edited",
    });
    expect((await t.run(async (ctx) => await ctx.db.get(ids.threadId)))?.titleStatus).toBe("ready");

    await asAnn.mutation(api.messages.updateUserMessage, {
      threadId: ids.threadId,
      messageId: ids.u1,
      content: "replacement opening question",
    });
    expect((await t.run(async (ctx) => await ctx.db.get(ids.threadId)))?.titleStatus).toBe("generating");
  });
});

describe("deprecated array-shaped names keep their old contract", () => {
  test("threads.listForCurrentUser, messages.listForThread and admin.listWorkspaces still return arrays", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const [threadId] = await seedThreads(t, "ann", 3);
    await seedThreads(t, "ann", 1, () => ({ incognito: true }));
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i += 1) {
        await ctx.db.insert("messages", {
          threadId: threadId!,
          userId: "ann",
          role: i % 2 === 0 ? "user" : "assistant",
          content: `old ${i}`,
          createdAt: BASE + i,
          updatedAt: BASE + i,
        });
      }
    });

    const sidebar = await t.withIdentity(ANN).query(api.threads.listForCurrentUser, {});
    expect(Array.isArray(sidebar)).toBe(true);
    expect(sidebar.map((x: { title: string }) => x.title)).toEqual([
      "ann thread 2",
      "ann thread 1",
      "ann thread 0",
    ]);

    const transcript = await t.withIdentity(ANN).query(api.messages.listForThread, { threadId: threadId! });
    expect(Array.isArray(transcript)).toBe(true);
    expect(transcript.map((m: { content: string }) => m.content)).toEqual(
      Array.from({ length: 5 }, (_, i) => `old ${i}`),
    );

    const workspaces = await t.withIdentity(DAVID).query(api.membership.admin.listWorkspaces, {});
    expect(Array.isArray(workspaces)).toBe(true);
    expect(workspaces).toEqual([
      expect.objectContaining({ name: "Acme HVAC", ownerEmail: "ann@acme.test", memberCount: 2 }),
    ]);

    // Same isolation as before.
    expect(await t.withIdentity(CAT).query(api.threads.listForCurrentUser, {})).toEqual([]);
    expect(await code(t.withIdentity(CAT).query(api.messages.listForThread, { threadId: threadId! }))).toBe(
      "UNCODED: Thread not found",
    );
    expect(await code(t.withIdentity(STRANGER).query(api.threads.listForCurrentUser, {}))).toBe("NOT_A_MEMBER");
    expect(await code(t.withIdentity(ANN).query(api.membership.admin.listWorkspaces, {}))).toBe("FORBIDDEN");
  });
});

describe("folders, pins, attachments and title search", () => {
  async function seedFolder(t: T, userId: string) {
    return await t.run(async (ctx) =>
      ctx.db.insert("folders", { userId, name: "Jobs", order: 0, createdAt: BASE, updatedAt: BASE }),
    );
  }

  test("a folder pages its own threads, most recently active first, and only for its owner", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const folderId = await seedFolder(t, "ann");
    // 12 filed (old, far past a 5-row sidebar page) and 20 newer loose ones.
    await seedThreads(t, "ann", 12, () => ({ folderId }));
    await t.run(async (ctx) => {
      for (let i = 0; i < 20; i += 1) {
        await ctx.db.insert("threads", {
          userId: "ann",
          title: `loose ${i}`,
          createdAt: BASE + 10_000_000 + i,
          updatedAt: BASE + 10_000_000 + i,
        });
      }
    });
    const asAnn = t.withIdentity(ANN);
    const sidebar = await asAnn.query(api.threads.listPage, page(5));
    expect(sidebar.page.some((x: { folderId: string | null }) => x.folderId === folderId)).toBe(false);

    const first = await asAnn.query(api.threads.listFolderPage, { folderId, ...page(5) });
    expect(first.page.map((x: { title: string }) => x.title)).toEqual(
      [11, 10, 9, 8, 7].map((i) => `ann thread ${i}`),
    );
    expect(first.isDone).toBe(false);
    const second = await asAnn.query(api.threads.listFolderPage, { folderId, ...page(5, first.continueCursor) });
    const third = await asAnn.query(api.threads.listFolderPage, { folderId, ...page(5, second.continueCursor) });
    expect(third.isDone).toBe(true);
    expect(new Set([...first.page, ...second.page, ...third.page].map((x: { id: string }) => x.id)).size).toBe(12);

    const asCat = await t.withIdentity(CAT).query(api.threads.listFolderPage, { folderId, ...page(50) });
    expect(asCat.page).toEqual([]);
    expect(asCat.isDone).toBe(true);
    expect(
      await code(t.withIdentity(STRANGER).query(api.threads.listFolderPage, { folderId, ...page(5) })),
    ).toBe("NOT_A_MEMBER");
  });

  test("pinning past the limit is refused with a clear message; unpinning and re-pinning still work", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const ids = await seedThreads(t, "ann", 101, (i) => (i < 100 ? { pinnedAt: BASE + i } : {}));
    const asAnn = t.withIdentity(ANN);
    let refused: unknown;
    try {
      await asAnn.mutation(api.threads.setPinned, { threadId: ids[100]!, pinned: true });
    } catch (error) {
      refused = error;
    }
    expect((refused as { data?: { code?: string; message?: string } }).data).toMatchObject({
      code: "PIN_LIMIT",
      message: "You can pin up to 100 chats. Unpin one first.",
    });
    // Re-pinning an already pinned thread is not a new pin.
    await asAnn.mutation(api.threads.setPinned, { threadId: ids[0]!, pinned: true });
    await asAnn.mutation(api.threads.setPinned, { threadId: ids[1]!, pinned: false });
    await asAnn.mutation(api.threads.setPinned, { threadId: ids[100]!, pinned: true });
    const pinned = await asAnn.query(api.threads.listPinnedForCurrentUser, {});
    expect(pinned).toHaveLength(100);
    expect(pinned.some((x: { id: string }) => x.id === ids[100])).toBe(true);
  });

  test("attachments page past the loaded transcript, only for the owner", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const [threadId] = await seedThreads(t, "ann", 1);
    await t.run(async (ctx) => {
      for (let i = 0; i < 30; i += 1) {
        await ctx.db.insert("messages", {
          threadId: threadId!,
          userId: "ann",
          role: "user",
          content: `m ${i}`,
          createdAt: BASE + i,
          updatedAt: BASE + i,
          // Only the two oldest messages carry files.
          ...(i < 2
            ? {
                attachments: [
                  { id: `file-${i}`, name: `f${i}.pdf`, size: 1, type: "application/pdf", url: `https://x.test/${i}`, text: "secret body" },
                ],
              }
            : {}),
        });
      }
    });
    const asAnn = t.withIdentity(ANN);
    const first = await asAnn.query(api.messages.listAttachmentsPage, { threadId: threadId!, ...page(20) });
    expect(first.page).toEqual([]);
    expect(first.isDone).toBe(false);
    const second = await asAnn.query(api.messages.listAttachmentsPage, {
      threadId: threadId!,
      ...page(20, first.continueCursor),
    });
    expect(second.isDone).toBe(true);
    expect(second.page.map((a: { id: string }) => a.id)).toEqual(["file-1", "file-0"]);
    expect(JSON.stringify(second.page)).not.toContain("secret body");
    expect(
      await code(t.withIdentity(CAT).query(api.messages.listAttachmentsPage, { threadId: threadId!, ...page(20) })),
    ).toBe("UNCODED: Thread not found");
  });

  test("several empty pages of messages before one old upload: the cursor walks to it", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const [threadId] = await seedThreads(t, "ann", 1);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        threadId: threadId!, userId: "ann", role: "user", content: "the old upload", createdAt: BASE, updatedAt: BASE,
        attachments: [{ id: "old-file", name: "old.pdf", size: 1, type: "application/pdf", url: "https://x.test/old" }],
      });
      for (let i = 1; i <= 35; i += 1) {
        await ctx.db.insert("messages", {
          threadId: threadId!, userId: "ann", role: "user", content: `m ${i}`, createdAt: BASE + i, updatedAt: BASE + i,
        });
      }
    });
    const asAnn = t.withIdentity(ANN);
    let cursor: string | null = null;
    const emptyPages: number[] = [];
    let found: Array<{ id: string }> = [];
    for (let n = 0; n < 10; n += 1) {
      const result: { page: Array<{ id: string }>; isDone: boolean; continueCursor: string } = await asAnn.query(
        api.messages.listAttachmentsPage,
        { threadId: threadId!, ...page(10, cursor) },
      );
      if (result.page.length === 0) emptyPages.push(n);
      found = found.concat(result.page);
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(emptyPages).toEqual([0, 1, 2]);
    expect(found.map((x) => x.id)).toEqual(["old-file"]);
  });

  test("title search and getMany reach unloaded threads, never someone else's, locked or incognito", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [
      ["ann", "ann@acme.test", "owner"],
      ["cat", "cat@acme.test", "member"],
    ]);
    const lock = { version: 1, salt: "s", iterations: 1, passwordWrapped: "p", recoveryWrapped: "r" };
    const ids = await t.run(async (ctx) => {
      const make = (userId: string, title: string, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("threads", { userId, title, createdAt: BASE, updatedAt: BASE, ...extra });
      return {
        old: await make("ann", "Compressor warranty claim"),
        hidden: await make("ann", "Compressor incognito", { incognito: true }),
        locked: await make("ann", "Compressor locked", { lock }),
        cats: await make("cat", "Compressor for cat"),
      };
    });
    const hits = await t.withIdentity(ANN).query(api.threads.searchTitles, { query: "compressor" });
    expect(hits.map((x: { id: string }) => x.id)).toEqual([ids.old]);

    // More hidden matches than a page of results: the real hit still shows.
    await t.run(async (ctx) => {
      for (let i = 0; i < 60; i += 1) {
        await ctx.db.insert("threads", {
          userId: "ann", title: "Compressor", createdAt: BASE, updatedAt: BASE,
          ...(i % 2 === 0 ? { incognito: true } : { lock }),
        });
      }
    });
    const crowded = await t.withIdentity(ANN).query(api.threads.searchTitles, { query: "compressor" });
    expect(crowded.map((x: { id: string }) => x.id)).toEqual([ids.old]);

    const many = await t.withIdentity(ANN).query(api.threads.getManyForCurrentUser, {
      threadIds: [ids.cats, ids.old, ids.hidden],
    });
    expect(many.map((x: { id: string }) => x.id)).toEqual([ids.old]);
    expect(await code(t.withIdentity(STRANGER).query(api.threads.searchTitles, { query: "compressor" }))).toBe(
      "NOT_A_MEMBER",
    );
  });
});

describe("lock and unlock refuse a transcript that changed mid-read", () => {
  const LOCK = { version: 1, salt: "s", iterations: 1, passwordWrapped: "p", recoveryWrapped: "r" };

  async function seedLocked(t: T) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Locked chat",
        createdAt: BASE,
        updatedAt: BASE,
        lock: LOCK,
        lockedTitle: "sealed-title",
      });
      const a = await ctx.db.insert("messages", {
        threadId, userId: "ann", role: "user", content: "cA", sealed: true, createdAt: BASE, updatedAt: 100,
      });
      const b = await ctx.db.insert("messages", {
        threadId, userId: "ann", role: "assistant", content: "cB", sealed: true, status: "complete",
        createdAt: BASE + 1, updatedAt: 100,
      });
      return { threadId, a, b };
    });
  }

  test("removeLock: a row edited between two page reads is refused even though a later row is newer", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const { threadId, a, b } = await seedLocked(t);
    // Page 1 reads A at updatedAt 100.
    const readA = 100;
    // A is edited at 200, then B at 300, before page 2 is read.
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { content: "cA-edited", updatedAt: 200 });
      await ctx.db.patch(b, { content: "cB-edited", updatedAt: 300 });
    });
    // Page 2 reads B at 300. The newest write the client saw is 300, so a
    // max-based check would pass and overwrite A with stale text.
    const readB = 300;
    expect(
      await code(
        t.withIdentity(ANN).mutation(api.lockedThreads.removeLock, {
          threadId,
          title: "T",
          bodies: [
            { messageId: a, content: "plain A (stale)", updatedAt: readA },
            { messageId: b, content: "plain B", updatedAt: readB },
          ],
        }),
      ),
    ).toBe("TRANSCRIPT_CHANGED");
    const after = await t.run(async (ctx) => ({ thread: await ctx.db.get(threadId), a: await ctx.db.get(a) }));
    expect(after.thread?.lock).toBeDefined();
    expect(after.a).toMatchObject({ content: "cA-edited", sealed: true });
  });

  test("lockThread: the same edit between page reads is refused", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const { threadId, a, b } = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Plain", createdAt: BASE, updatedAt: BASE });
      const a = await ctx.db.insert("messages", {
        threadId, userId: "ann", role: "user", content: "A", createdAt: BASE, updatedAt: 100,
      });
      const b = await ctx.db.insert("messages", {
        threadId, userId: "ann", role: "user", content: "B", createdAt: BASE + 1, updatedAt: 100,
      });
      return { threadId, a, b };
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { content: "A edited", updatedAt: 200 });
      await ctx.db.patch(b, { content: "B edited", updatedAt: 300 });
    });
    expect(
      await code(
        t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
          threadId,
          lock: LOCK,
          lockedTitle: "sealed",
          bodies: [
            { messageId: a, content: "sealed-A-stale", updatedAt: 100 },
            { messageId: b, content: "sealed-B", updatedAt: 300 },
          ],
        }),
      ),
    ).toBe("TRANSCRIPT_CHANGED");
    const after = await t.run(async (ctx) => ({ thread: await ctx.db.get(threadId), a: await ctx.db.get(a) }));
    expect(after.thread?.lock).toBeUndefined();
    expect(after.a).toMatchObject({ content: "A edited" });
  });

  test("removeLock: a turn added after the read is refused and nothing is written", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const { threadId, a, b } = await seedLocked(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        threadId, userId: "ann", role: "user", content: "cC", sealed: true, createdAt: BASE + 10, updatedAt: 400,
      });
    });
    expect(
      await code(
        t.withIdentity(ANN).mutation(api.lockedThreads.removeLock, {
          threadId,
          title: "T",
          bodies: [
            { messageId: a, content: "plain A", updatedAt: 100 },
            { messageId: b, content: "plain B", updatedAt: 100 },
          ],
        }),
      ),
    ).toBe("TRANSCRIPT_CHANGED");
    expect((await t.run(async (ctx) => ctx.db.get(threadId)))?.lock).toBeDefined();
  });

  test("removeLock: a current read with every row's version succeeds", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const { threadId, a, b } = await seedLocked(t);
    await t.withIdentity(ANN).mutation(api.lockedThreads.removeLock, {
      threadId,
      title: "Real title",
      bodies: [
        { messageId: a, content: "plain A", updatedAt: 100 },
        { messageId: b, content: "plain B", updatedAt: 100 },
      ],
    });
    const after = await t.run(async (ctx) => ({ thread: await ctx.db.get(threadId), a: await ctx.db.get(a) }));
    expect(after.thread?.lock).toBeUndefined();
    expect(after.thread?.title).toBe("Real title");
    expect(after.a).toMatchObject({ content: "plain A" });
    expect(after.a?.sealed).toBeUndefined();
  });

  test("an old client without per-row versions is refused, even with full coverage, and nothing is written", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const { threadId, a, b } = await seedLocked(t);
    const refusal = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        return (error as { data?: unknown }).data;
      }
      return undefined;
    };
    expect(
      await refusal(
        t.withIdentity(ANN).mutation(api.lockedThreads.removeLock, {
          threadId,
          title: "T",
          bodies: [
            { messageId: a, content: "plain A" },
            { messageId: b, content: "plain B" },
          ],
        }),
      ),
    ).toMatchObject({ code: "PAGE_OUT_OF_DATE", message: "This page is out of date. Reload and try again." });
    const unlockedAfter = await t.run(async (ctx) => ({ thread: await ctx.db.get(threadId), a: await ctx.db.get(a) }));
    expect(unlockedAfter.thread?.lock).toBeDefined();
    expect(unlockedAfter.a).toMatchObject({ content: "cA", sealed: true });

    // lockThread the same way, on a plain thread.
    const { plainId, m } = await t.run(async (ctx) => {
      const plainId = await ctx.db.insert("threads", { userId: "ann", title: "Plain", createdAt: BASE, updatedAt: BASE });
      const m = await ctx.db.insert("messages", {
        threadId: plainId, userId: "ann", role: "user", content: "hello", createdAt: BASE, updatedAt: BASE,
      });
      return { plainId, m };
    });
    expect(
      await refusal(
        t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
          threadId: plainId,
          lock: LOCK,
          lockedTitle: "sealed",
          bodies: [{ messageId: m, content: "sealed-hello" }],
        }),
      ),
    ).toMatchObject({ code: "PAGE_OUT_OF_DATE" });
    const lockedAfter = await t.run(async (ctx) => ({ thread: await ctx.db.get(plainId), m: await ctx.db.get(m) }));
    expect(lockedAfter.thread?.lock).toBeUndefined();
    expect(lockedAfter.m).toMatchObject({ content: "hello" });
  });

  test("locking an empty thread needs no versions", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const threadId = await t.run(async (ctx) =>
      ctx.db.insert("threads", { userId: "ann", title: "Empty", createdAt: BASE, updatedAt: BASE }),
    );
    await t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
      threadId,
      lock: LOCK,
      lockedTitle: "sealed",
      bodies: [],
    });
    expect((await t.run(async (ctx) => ctx.db.get(threadId)))?.lock).toBeDefined();
  });
});

describe("team roster: removed seats never crowd out active ones", () => {
  test("1,001 removed seats ahead of them, the caller (isYou) and a teammate still list", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Acme HVAC",
        ownerUserId: "ann",
        createdAt: BASE,
        kind: "company",
      });
      // Historical removed seats, all older than the active ones.
      for (let i = 0; i < 1001; i += 1) {
        await ctx.db.insert("memberships", {
          workspaceId,
          userId: `gone-${i}`,
          email: `gone${i}@acme.test`,
          role: "member",
          status: "removed",
          createdAt: BASE,
          updatedAt: BASE,
        });
      }
      for (const [userId, email, role] of [
        ["ann", "ann@acme.test", "owner"],
        ["cat", "cat@acme.test", "member"],
      ] as const) {
        await ctx.db.insert("memberships", {
          workspaceId, userId, email, role, status: "active", createdAt: BASE + 1, updatedAt: BASE + 1,
        });
      }
    });
    const roster = await t.withIdentity(ANN).query(api.membership.members.list, {});
    expect(roster.map((row: { email: string; isYou: boolean }) => [row.email, row.isYou])).toEqual([
      ["ann@acme.test", true],
      ["cat@acme.test", false],
    ]);
    const asCat = await t.withIdentity(CAT).query(api.membership.members.list, {});
    expect(asCat.find((row: { isYou: boolean }) => row.isYou)?.email).toBe("cat@acme.test");
  });
});

describe("search queries past Convex's 16-term limit", () => {
  test("a 20+ term query and a punctuation-heavy model number search their first 16 terms", async () => {
    const t = setup();
    await seedCompany(t, "Acme HVAC", [["ann", "ann@acme.test", "owner"]]);
    const threadId = await t.run(async (ctx) =>
      ctx.db.insert("threads", { userId: "ann", title: "RTU-48C/3.5 ton (R410A) compressor", createdAt: BASE, updatedAt: BASE }),
    );
    const asAnn = t.withIdentity(ANN);
    const long = ["rtu", ...Array.from({ length: 24 }, (_, i) => `word${i}`)].join(" ");
    expect(clampSearchTerms(long)).toEqual({
      text: ["rtu", ...Array.from({ length: 15 }, (_, i) => `word${i}`)].join(" "),
      clamped: true,
    });
    // Must not throw; the clamp is what reaches the index.
    await asAnn.query(api.threads.searchTitles, { query: long });
    await asAnn.query(api.historySearch.deepSearch, { query: long });

    const model = "RTU-48C/3.5 (R410A) #7; [x]{y} -- 12/24/36/48/60/72/84/96/108/120/132/144";
    expect(clampSearchTerms(model).clamped).toBe(true);
    expect(clampSearchTerms("RTU-48C/3.5").text).toBe("RTU 48C 3 5");
    const hits = await asAnn.query(api.threads.searchTitles, { query: "RTU-48C/3.5" });
    expect(hits.map((x: { id: string }) => x.id)).toEqual([threadId]);
    await asAnn.query(api.historySearch.deepSearch, { query: model });
    expect(await asAnn.query(api.threads.searchTitles, { query: "/// --- ;;;" })).toEqual([]);
  });
});
