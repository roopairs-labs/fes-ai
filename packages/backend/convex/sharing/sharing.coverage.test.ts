/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { documentShareLink, visualShareLink } from "../shareLinks";
import { addTeamMember, isTeamMember, removeTeamMember, teamIdsFor } from "./teams";
import { decideThreadAccess } from "./threadAccess";
import { DOWNLOADS_PER_WINDOW, DOWNLOAD_WINDOW_MS, contentDisposition } from "./viewer";

/* Chat sharing with audiences switched on: chats that must stay closed, team
   rows that don't add up, and the edges of the attachment route. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://sharing.test";
const LOCK: Doc<"threads">["lock"] = {
  version: 1,
  salt: "salt",
  iterations: 1,
  passwordWrapped: "iv.password",
  recoveryWrapped: "iv.recovery",
};

type ChatFields = Partial<Pick<Doc<"threads">, "audience" | "teamId" | "lock">>;
type TeamRow = { teamId: Id<"teams">; workspaceId: Id<"workspaces"> };

/** Ann owns Acme and Cat is a member there, on the Install team. Gus owns Beta. */
async function world() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const workspace = (name: string, ownerUserId: string) =>
      ctx.db.insert("workspaces", { name, ownerUserId, createdAt: 1, kind: "company" });
    const team = (workspaceId: Id<"workspaces">, name: string) =>
      ctx.db.insert("teams", { workspaceId, name, createdBy: "ann", createdAt: 1 });
    const acme = await workspace("Acme HVAC", "ann");
    const beta = await workspace("Beta Refrigeration", "gus");
    for (const [workspaceId, userId, role] of [
      [acme, "ann", "owner"],
      [acme, "cat", "member"],
      [beta, "gus", "owner"],
    ] as const) {
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role,
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      });
    }
    const install = await team(acme, "Install");
    const betaTeam = await team(beta, "Service");
    await addTeamMember(ctx, { teamId: install, userId: "cat", addedBy: "ann" });
    return { acme, beta, install, betaTeam };
  });

  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
  /** One of Ann's chats in Acme. */
  const chat = (fields: ChatFields) =>
    t.run((ctx) =>
      ctx.db.insert("threads", {
        userId: "ann",
        title: "Walk-in cooler quote",
        workspaceId: ids.acme,
        createdAt: 1,
        updatedAt: 1,
        ...fields,
      }),
    );
  const read = (threadId: Id<"threads">, userId: string) =>
    t.run(async (ctx) => decideThreadAccess(ctx, await ctx.db.get(threadId), userId, "read"));
  const teamsOf = (userId: string) => t.run((ctx) => teamIdsFor(ctx, { workspaceId: ids.acme, userId }));
  const onTeam = (teamId: Id<"teams">, userId: string) => t.run((ctx) => isTeamMember(ctx, { teamId, userId }));
  const teamRow = (row: TeamRow) =>
    t.run((ctx) => ctx.db.insert("teamMembers", { ...row, userId: "cat", active: true, addedBy: "ann", addedAt: 1 }));
  return { t, as, chat, read, teamsOf, onTeam, teamRow, ...ids };
}

beforeEach(() => vi.stubEnv("FES_THREAD_AUDIENCES", "on"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("chats that stay closed to teammates", () => {
  test.each(["workspace", "team"] as const)("a locked chat, even one shared with the %s", async (audience) => {
    const { chat, read, install } = await world();
    const shared = await chat({ audience, teamId: install });
    expect(await read(shared, "cat")).toEqual({ allowed: true, via: audience });
    const locked = await chat({ audience, teamId: install, lock: LOCK });
    expect(await read(locked, "cat")).toEqual({ allowed: false, reason: "not_shareable" });
    expect(await read(locked, "ann")).toEqual({ allowed: true, via: "owner" });
  });

  test("a chat made private again, though it still names the team it was shared with", async () => {
    const { chat, read, install } = await world();
    for (const audience of ["private", undefined] as const) {
      expect(await read(await chat({ audience, teamId: install }), "cat")).toEqual({
        allowed: false,
        reason: "not_granted",
      });
    }
  });

  test("a team chat whose team was never set or has been deleted", async () => {
    const { t, chat, read, install } = await world();
    const noTeam = await chat({ audience: "team" });
    const deletedTeam = await chat({ audience: "team", teamId: install });
    await t.run((ctx) => ctx.db.delete(install));
    for (const threadId of [noTeam, deletedTeam]) {
      expect(await read(threadId, "cat")).toEqual({ allowed: false, reason: "not_granted" });
    }
  });
});

describe("team rows that don't add up", () => {
  test("a row naming the wrong workspace puts nobody on a team", async () => {
    const { teamsOf, onTeam, teamRow, acme, beta, install, betaTeam, t } = await world();
    await teamRow({ teamId: betaTeam, workspaceId: acme });
    expect(await teamsOf("cat")).toEqual([install]);
    const parts = await t.run((ctx) =>
      ctx.db.insert("teams", { workspaceId: acme, name: "Parts", createdBy: "ann", createdAt: 1 }),
    );
    await teamRow({ teamId: parts, workspaceId: beta });
    expect(await onTeam(parts, "cat")).toBe(false);
  });

  test("a deleted team has no members and can't be joined", async () => {
    const { t, teamsOf, onTeam, install } = await world();
    await t.run((ctx) => ctx.db.delete(install));
    expect(await teamsOf("cat")).toEqual([]);
    expect(await onTeam(install, "cat")).toBe(false);
    const join = t.run((ctx) => addTeamMember(ctx, { teamId: install, userId: "ann", addedBy: "ann" }));
    await expect(join).rejects.toMatchObject({ data: { code: "TEAM_NOT_FOUND" } });
  });

  test("a team listed twice for someone counts once", async () => {
    const { teamsOf, teamRow, acme, install } = await world();
    await teamRow({ teamId: install, workspaceId: acme });
    expect(await teamsOf("cat")).toEqual([install]);
  });
});

describe("joining and leaving a team", () => {
  test("a repeated add or remove keeps who did it first, and when", async () => {
    const { t, install } = await world();
    const rows = () => t.run((ctx) => ctx.db.query("teamMembers").collect());
    const target = { teamId: install, userId: "cat" };
    const joined = await rows();
    vi.setSystemTime(Date.now() + 60_000);
    await t.run((ctx) => addTeamMember(ctx, { ...target, addedBy: "gus" }));
    expect(await rows()).toEqual(joined);

    await t.run((ctx) => removeTeamMember(ctx, { ...target, removedBy: "ann" }));
    const left = await rows();
    expect(left).toMatchObject([{ active: false, removedBy: "ann" }]);
    vi.setSystemTime(Date.now() + 60_000);
    await t.run((ctx) => removeTeamMember(ctx, { ...target, removedBy: "gus" }));
    expect(await rows()).toEqual(left);
  });

  test("removing someone who was never on the team is not an error", async () => {
    const { t, install, onTeam } = await world();
    await t.run((ctx) => removeTeamMember(ctx, { teamId: install, userId: "ann", removedBy: "ann" }));
    expect(await onTeam(install, "cat")).toBe(true);
  });
});

describe("downloading a file from a shared chat", () => {
  const NINE_AM = Date.UTC(2027, 0, 4, 9);

  async function withFile(fields: ChatFields = {}) {
    const base = await world();
    const { t, as, chat } = base;
    const threadId = await chat({ audience: "workspace", ...fields });
    const { messageId, storageId } = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["fan motor,2"], { type: "text/csv" }));
      const messageId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content: "Price these out",
        createdAt: 1,
        updatedAt: 1,
        attachments: [{ id: "att_1", name: "parts.csv", size: 11, type: "text/csv", storageId }],
      });
      return { messageId, storageId };
    });
    const url = `/sharing/attachment?messageId=${messageId}&attachmentId=att_1`;
    const download = async (subject: string, path = url) => (await as(subject).fetch(path)).status;
    const counts = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("sharingDownloadWindows").collect()).map(({ userId, windowStart, count }) => ({
          userId,
          windowStart,
          count,
        })),
      );
    return { ...base, threadId, messageId, storageId, url, download, counts };
  }

  test("asks a signed-out person to sign in", async () => {
    const { t, url } = await withFile();
    const response = await t.fetch(url);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Sign in to continue.");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("a link missing its message or file finds nothing and uses up no download", async () => {
    const { download, counts, messageId } = await withFile();
    for (const query of ["", `?messageId=${messageId}`, "?attachmentId=att_1"]) {
      expect(await download("cat", `/sharing/attachment${query}`)).toBe(404);
    }
    expect(await counts()).toEqual([]);
  });

  test("a link naming a message with no files finds nothing", async () => {
    const { t, download, threadId } = await withFile();
    const plain = await t.run((ctx) =>
      ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "Thanks", createdAt: 2, updatedAt: 2 }),
    );
    expect(await download("cat", `/sharing/attachment?messageId=${plain}&attachmentId=att_1`)).toBe(404);
  });

  test("a locked chat gives out no files, not even to its owner", async () => {
    const { download } = await withFile({ lock: LOCK });
    expect(await download("cat")).toBe(404);
    expect(await download("ann")).toBe(404);
  });

  test.each(["chat", "message", "file"] as const)("nothing is found once the %s is gone", async (gone) => {
    const { t, download, threadId, messageId, storageId } = await withFile();
    expect(await download("cat")).toBe(200);
    await t.run(async (ctx) => {
      if (gone === "file") await ctx.storage.delete(storageId);
      else await ctx.db.delete(gone === "chat" ? threadId : messageId);
    });
    expect(await download("cat")).toBe(404);
  });

  test("a new minute brings a new allowance and clears only that person's old count", async () => {
    vi.setSystemTime(NINE_AM);
    const { t, download, counts } = await withFile();
    const full = { windowStart: NINE_AM, count: DOWNLOADS_PER_WINDOW };
    await t.run(async (ctx) => {
      for (const userId of ["cat", "ann"]) await ctx.db.insert("sharingDownloadWindows", { userId, ...full });
    });
    vi.setSystemTime(NINE_AM + DOWNLOAD_WINDOW_MS - 1_000);
    expect(await download("cat")).toBe(429);
    vi.setSystemTime(NINE_AM + DOWNLOAD_WINDOW_MS);
    expect(await download("cat")).toBe(200);
    expect(await counts()).toEqual([
      { userId: "ann", ...full },
      { userId: "cat", windowStart: NINE_AM + DOWNLOAD_WINDOW_MS, count: 1 },
    ]);
  });

  test("someone signed out has no download to spend and leaves no count", async () => {
    const { t, counts, messageId } = await withFile();
    expect(await t.query(internal.sharing.viewer.hasDownloadSlot, {})).toBe(false);
    expect(await t.mutation(internal.sharing.viewer.takeDownloadSlot, {})).toBe(false);
    expect(await t.query(internal.sharing.viewer.attachmentGrant, { messageId, attachmentId: "att_1" })).toBeNull();
    expect(await counts()).toEqual([]);
  });

  test("a very long file name keeps its full form and a shortened plain one", () => {
    const name = `${"a".repeat(200)}.pdf`;
    expect(contentDisposition(name)).toBe(`attachment; filename="${"a".repeat(150)}"; filename*=UTF-8''${name}`);
  });
});

test("links in replies open on this site, with or without a slash after its address", () => {
  for (const site of ["https://beta.fes.test", "https://beta.fes.test/"]) {
    vi.stubEnv("SITE_URL", site);
    expect(documentShareLink("abc123")).toBe("https://beta.fes.test/doc/abc123");
    expect(visualShareLink("abc123")).toBe("https://beta.fes.test/visual/abc123");
  }
});
