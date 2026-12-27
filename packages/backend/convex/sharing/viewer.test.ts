/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { addTeamMember, isTeamMember, teamIdsFor } from "./teams";
import {
  DOWNLOADS_PER_WINDOW,
  MAX_DOWNLOAD_BYTES,
  contentDisposition,
  safeContentType,
} from "./viewer";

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
  vi.restoreAllMocks();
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

  test("listPage (the paged transcript) gives readers the same reader payload, owners the full one", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    const paginationOpts = { numItems: 100, cursor: null };
    const legacy = await t.withIdentity(as("cat")).query(api.messages.listForThread, { threadId });
    const reader = await t.withIdentity(as("cat")).query(api.messages.listPage, { threadId, paginationOpts });
    // Newest first, so reversed into reading order it matches the legacy list.
    expect([...reader.page].reverse()).toEqual(legacy);
    expect(reader.page.every((m: Record<string, unknown>) => m.viewer === true || m.role === "assistant")).toBe(true);
    const owner = await t.withIdentity(as("ann")).query(api.messages.listPage, { threadId, paginationOpts });
    expect((owner.page as Array<Record<string, any>>).find((m) => m.role === "user")!.attachments[0].url).toMatch(/^http/);
    vi.stubEnv("FES_THREAD_AUDIENCES", "");
    expect(
      await t
        .withIdentity(as("cat"))
        .query(api.messages.listPage, { threadId, paginationOpts })
        .then(() => "ok", (e: Error) => e.message),
    ).toContain("Thread not found");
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
    const reader = await t
      .withIdentity(as("cat"))
      .query(api.threads.getThreadArtifacts, { threadId, sandboxedPreview: true });
    expect(reader.visualizations).toEqual([
      expect.objectContaining({ title: "Options chart", shortId: null }),
    ]);
    // An old client gets no visual it would have to open without a link.
    expect((await t.withIdentity(as("cat")).query(api.threads.getThreadArtifacts, { threadId })).visualizations).toEqual([]);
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
    // No active seat: 403 in either access mode, before the thread check.
    expect((await t.withIdentity(as("cat")).fetch(path(userMessage))).status).toBe(403);
  });

  test.each(["invite_only", "public"])(
    "a seatless platform admin gets no seat from the route (%s mode)",
    async (mode) => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "root");
      const { t, userMessage } = await world();
      const rootRows = () =>
        t.run(async (ctx) =>
          (await ctx.db.query("memberships").collect()).filter((row) => row.userId === "root"),
        );
      const root = t.withIdentity(as("root"));
      // Flag off: 404 before anything that could create a seat.
      for (const method of ["HEAD", "GET"]) {
        expect((await root.fetch(path(userMessage), { method })).status).toBe(404);
      }
      expect(await rootRows()).toHaveLength(0);
      // Flag on: still no bootstrap; no existing seat means 403.
      vi.stubEnv("FES_THREAD_AUDIENCES", "on");
      for (const method of ["HEAD", "GET"]) {
        expect((await root.fetch(path(userMessage), { method })).status).toBe(403);
      }
      expect(await rootRows()).toHaveLength(0);
      expect(await t.run(async (ctx) => ctx.db.query("sharingDownloadWindows").collect())).toHaveLength(0);
    },
  );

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

describe("owner count ignores removed rows", () => {
  test("an owner can leave when the other owner sits behind 1,000 removed seats", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const { t, acme, seats } = await world();
    await t.run(async (ctx) => {
      for (let i = 0; i < 1000; i += 1) {
        await ctx.db.insert("memberships", {
          workspaceId: acme,
          userId: `gone_${i}`,
          email: `gone_${i}@example.test`,
          role: "member",
          status: "removed",
          createdAt: 2,
          updatedAt: 2,
        });
      }
      await ctx.db.insert("memberships", {
        workspaceId: acme,
        userId: "zoe",
        email: "zoe@example.test",
        role: "owner",
        status: "active",
        createdAt: 3,
        updatedAt: 3,
      });
    });
    await t.withIdentity(as("ann")).mutation(api.membership.members.remove, { membershipId: seats.ann! });
    expect((await t.run(async (ctx) => ctx.db.get(seats.ann!)))?.status).toBe("removed");
  });

  test("the last active owner still can't leave", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const { t, seats } = await world();
    const error = await t
      .withIdentity(as("ann"))
      .mutation(api.membership.members.remove, { membershipId: seats.ann! })
      .catch((e: { data?: { code?: string } }) => e.data?.code);
    expect(error).toBe("LAST_OWNER");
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

describe("download hardening", () => {
  const path = (messageId: string, attachmentId = "att_1") =>
    `/sharing/attachment?messageId=${messageId}&attachmentId=${attachmentId}`;

  async function addAttachment(
    t: T,
    threadId: Id<"threads">,
    file: { name: string; type: string; bytes: BlobPart },
  ) {
    return await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([file.bytes]));
      return await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content: "see file",
        createdAt: 5,
        updatedAt: 5,
        attachments: [{ id: "att_1", name: file.name, size: 1, type: file.type, storageId }],
      });
    });
  }

  test("HEAD answers from metadata with no body", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, userMessage } = await world();
    const head = await t.withIdentity(as("cat")).fetch(path(userMessage), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe("21");
    expect(await head.text()).toBe("");
  });

  test("files over the size bound are refused", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    const big = await addAttachment(t, threadId, {
      name: "huge.bin",
      type: "application/pdf",
      bytes: new Uint8Array(MAX_DOWNLOAD_BYTES + 1),
    });
    expect((await t.withIdentity(as("cat")).fetch(path(big))).status).toBe(413);
  });

  test("unknown or runnable types go out as octet-stream, with a safe filename", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, threadId } = await world();
    const html = await addAttachment(t, threadId, {
      name: '../a"b\r\nX-Evil: 1;.html',
      type: "text/html",
      bytes: "<script>alert(1)</script>",
    });
    const response = await t.withIdentity(as("cat")).fetch(path(html));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    const disposition = response.headers.get("Content-Disposition")!;
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(disposition).toBe(
      `attachment; filename="a_bX-Evil: 1_.html"; filename*=UTF-8''a%22bX-Evil%3A%201%3B.html`,
    );
  });

  test("safeContentType and contentDisposition", () => {
    expect(safeContentType("text/csv; charset=utf-8")).toBe("text/csv");
    expect(safeContentType("IMAGE/PNG")).toBe("image/png");
    for (const risky of ["text/html", "image/svg+xml", "application/javascript", "text/xml", ""]) {
      expect(safeContentType(risky)).toBe("application/octet-stream");
    }
    expect(contentDisposition("C:\\docs\\report (final)*.pdf")).toBe(
      `attachment; filename="report (final)*.pdf"; filename*=UTF-8''report%20%28final%29%2A.pdf`,
    );
    expect(contentDisposition("Devis été.pdf")).toBe(
      `attachment; filename="Devis _t_.pdf"; filename*=UTF-8''Devis%20%C3%A9t%C3%A9.pdf`,
    );
    expect(contentDisposition("/\r\n")).toBe(`attachment; filename="attachment"; filename*=UTF-8''attachment`);
  });

  test("a per-person rate limit: GET spends, HEAD only checks and never writes", async () => {
    vi.stubEnv("FES_THREAD_AUDIENCES", "on");
    const { t, userMessage } = await world();
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    const cat = t.withIdentity(as("cat"));
    const counters = () => t.run(async (ctx) => ctx.db.query("sharingDownloadWindows").collect());
    expect((await cat.fetch(path(userMessage), { method: "HEAD" })).status).toBe(200);
    expect(await counters()).toHaveLength(0);
    for (let i = 0; i < DOWNLOADS_PER_WINDOW; i += 1) {
      expect((await cat.fetch(path(userMessage))).status).toBe(200);
    }
    const before = JSON.stringify(await counters());
    const limited = await cat.fetch(path(userMessage));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect((await cat.fetch(path(userMessage), { method: "HEAD" })).status).toBe(429);
    expect(JSON.stringify(await counters())).toBe(before);
    // Someone else has their own budget.
    expect((await t.withIdentity(as("ann")).fetch(path(userMessage))).status).toBe(200);
  });
});

describe("artifacts need a live parent chat", () => {
  // Regression case from the purchasing chat's latePrivacy.test.ts, copied in.
  test("an incognito visual cannot be created after the owner closes the chat", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const { t } = await world();
    const ann = t.withIdentity(as("ann"));
    const { threadId, assistantId } = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", { userId: "ann", title: "Scratch", createdAt: 1, updatedAt: 1, incognito: true });
      const message = await ctx.db.insert("messages", {
        threadId: id,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId: id, assistantId: message };
    });
    expect(await ann.mutation(api.threads.purgeIncognito, { threadId })).toEqual({ purged: 1 });
    expect(await t.run(async (ctx) => ctx.db.get(threadId))).toBeNull();
    const late = await t
      .mutation(internal.html.createStreamingHtml, { threadId, userId: "ann", kind: "inline", createdByMessageId: assistantId })
      .catch(() => null);
    if (late) {
      await t.mutation(internal.html.finalizeStreamingHtml, { htmlId: late.htmlId, title: "Synthetic chart", content: "<p>Synthetic</p>" });
    }
    const saved = await t.run(async (ctx) =>
      ctx.db.query("htmlArtifacts").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect(),
    );
    expect(saved.length).toBe(0);
    // Same for a late document.
    expect(
      await failure(
        t.mutation(internal.documents.openStreamingDocument, { threadId, userId: "ann", assistantId, format: "markdown" }),
      ),
    ).not.toBeNull();
    expect(
      await t.run(async (ctx) => ctx.db.query("documents").withIndex("by_thread", (q) => q.eq("threadId", threadId)).collect()),
    ).toHaveLength(0);
  });

  test("rows whose chat is gone: finalize, patch and edits write nothing; links and mints deny", async () => {
    const { t } = await world();
    const ids = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Gone", createdAt: 1, updatedAt: 1 });
      const documentId = await ctx.db.insert("documents", {
        threadId,
        userId: "ann",
        title: "Doc",
        content: "old body",
        hasContent: true,
        status: "streaming",
        shortId: "orphandoc001",
        updatedAt: 1,
      });
      const htmlId = await ctx.db.insert("htmlArtifacts", {
        threadId,
        userId: "ann",
        kind: "full",
        title: "Viz",
        content: "<p>old</p>",
        status: "streaming",
        shortId: "orphanviz001",
        updatedAt: 1,
      });
      // The chat is deleted out from under a stream that already opened rows.
      await ctx.db.delete(threadId);
      return { threadId, documentId, htmlId };
    });
    await t.mutation(internal.documents.patchStreamingContent, { documentId: ids.documentId, title: "T", content: "late" });
    await t.mutation(internal.documents.finalizeDocument, {
      documentId: ids.documentId,
      title: "Late",
      content: "late body",
      format: "markdown",
    });
    await t.mutation(internal.html.patchHtmlContent, { htmlId: ids.htmlId, content: "<p>late</p>" });
    await t.mutation(internal.html.finalizeStreamingHtml, { htmlId: ids.htmlId, title: "Late", content: "<p>late</p>" });
    const docEdit = await t.mutation(internal.documents.applyDocumentEdits, {
      documentId: ids.documentId,
      userId: "ann",
      threadId: ids.threadId,
      edits: [{ find: "old", replace: "new" }],
    });
    const vizEdit = await t.mutation(internal.html.applyHtmlEdits, {
      htmlId: ids.htmlId,
      userId: "ann",
      threadId: ids.threadId,
      edits: [{ find: "old", replace: "new" }],
    });
    expect([docEdit.ok, vizEdit.ok]).toEqual([false, false]);
    const rows = await t.run(async (ctx) => ({ doc: await ctx.db.get(ids.documentId), viz: await ctx.db.get(ids.htmlId) }));
    expect([rows.doc?.status, rows.doc?.title, rows.viz?.status, rows.viz?.title]).toEqual(["streaming", "Doc", "streaming", "Viz"]);
    // Even if such a row were complete, its link would not open.
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.documentId, { status: "complete" });
      await ctx.db.patch(ids.htmlId, { status: "complete" });
    });
    const signedIn = t.withIdentity(as("ann"));
    expect(await signedIn.query(api.documents.getSharedDocument, { shortId: "orphandoc001" })).toBeNull();
    expect(await signedIn.query(api.html.getSharedArtifact, { shortId: "orphanviz001" })).toBeNull();
    // The mint denies before its early return for an existing token.
    expect(
      await failure(t.withIdentity(as("ann")).mutation(api.documents.ensureDocumentShareId, { documentId: ids.documentId })),
    ).toContain("Document not found");
  });
});

describe("owner views of incognito and orphaned artifacts", () => {
  test("legacy incognito artifacts keep content for the owner but carry shortId null; orphans read as gone", async () => {
    const { t, threadId } = await world();
    const ids = await t.run(async (ctx) => {
      const scratch = await ctx.db.insert("threads", { userId: "ann", title: "Scratch", createdAt: 1, updatedAt: 1, incognito: true });
      const documentId = await ctx.db.insert("documents", {
        threadId: scratch,
        userId: "ann",
        title: "Notes",
        content: "owner notes",
        hasContent: true,
        status: "complete",
        shortId: "legacydocinc",
        updatedAt: 1,
      });
      const htmlId = await ctx.db.insert("htmlArtifacts", {
        threadId: scratch,
        userId: "ann",
        kind: "full",
        title: "Chart",
        content: "<p>owner chart</p>",
        status: "complete",
        shortId: "legacyvizinc",
        updatedAt: 1,
      });
      const gone = await ctx.db.insert("threads", { userId: "ann", title: "Gone", createdAt: 1, updatedAt: 1 });
      const orphanDoc = await ctx.db.insert("documents", {
        threadId: gone,
        userId: "ann",
        title: "Orphan",
        content: "x",
        hasContent: true,
        status: "complete",
        updatedAt: 1,
      });
      const orphanViz = await ctx.db.insert("htmlArtifacts", {
        threadId: gone,
        userId: "ann",
        kind: "full",
        title: "Orphan",
        content: "<p>x</p>",
        status: "complete",
        updatedAt: 1,
      });
      await ctx.db.delete(gone);
      return { scratch, documentId, htmlId, orphanDoc, orphanViz };
    });
    const ann = t.withIdentity(as("ann"));
    const doc = await ann.query(api.documents.getDocument, { documentId: ids.documentId });
    expect(doc).toMatchObject({ title: "Notes", content: "owner notes", shortId: null });
    // Sandbox-aware client: content kept, no link.
    const viz = await ann.query(api.html.getHtmlArtifact, { htmlId: ids.htmlId, sandboxedPreview: true });
    expect(viz).toMatchObject({ title: "Chart", content: "<p>owner chart</p>", shortId: null });
    const listed = await ann.query(api.threads.getThreadArtifacts, { threadId: ids.scratch, sandboxedPreview: true });
    expect(listed.documents.map((d: { title: string }) => d.title)).toEqual(["Notes"]);
    expect(listed.visualizations).toEqual([expect.objectContaining({ title: "Chart", shortId: null })]);
    // Old client (no capability): no incognito HTML at all.
    expect(await ann.query(api.html.getHtmlArtifact, { htmlId: ids.htmlId })).toBeNull();
    const legacyList = await ann.query(api.threads.getThreadArtifacts, { threadId: ids.scratch });
    expect(legacyList.visualizations).toEqual([]);
    expect(legacyList.documents.map((d: { title: string }) => d.title)).toEqual(["Notes"]);
    // A normal chat's owner keeps the token.
    const normal = await ann.query(api.threads.getThreadArtifacts, { threadId });
    expect(normal.visualizations[0]).toMatchObject({ shortId: "legacyvisual1" });
    expect(await ann.query(api.documents.getDocument, { documentId: ids.orphanDoc })).toBeNull();
    expect(await ann.query(api.html.getHtmlArtifact, { htmlId: ids.orphanViz })).toBeNull();
    expect(await ann.query(api.html.getHtmlArtifact, { htmlId: ids.orphanViz, sandboxedPreview: true })).toBeNull();
    // Manual edits: the incognito owner can still edit; an orphan can't be.
    await ann.mutation(api.documents.updateDocumentContent, { documentId: ids.documentId, content: "edited" });
    expect(await ann.query(api.documents.getDocument, { documentId: ids.documentId })).toMatchObject({ content: "edited" });
    expect(
      await failure(ann.mutation(api.documents.updateDocumentContent, { documentId: ids.orphanDoc, content: "x" })),
    ).toMatch(/Document not found/);
    const orphanBody = await t.run(async (ctx) => (await ctx.db.get(ids.orphanDoc))!);
    expect(orphanBody.updatedAt).toBe(1);
  });

  test("old clients never get tokenless HTML; tokened visuals are unchanged for them", async () => {
    const { t, threadId } = await world();
    const ids = await t.run(async (ctx) => {
      await ctx.db.patch(threadId, { shareId: "sharenormal1" });
      const tokenless = await ctx.db.insert("htmlArtifacts", {
        threadId,
        userId: "ann",
        kind: "full",
        title: "Old chart",
        content: "<script>alert(1)</script>",
        status: "complete",
        updatedAt: 2,
      });
      const tokened = (await ctx.db.query("htmlArtifacts").withIndex("by_short_id", (q) => q.eq("shortId", "legacyvisual1")).first())!._id;
      // A reply with a card for each: the share page shows only those.
      await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "Two charts.",
        status: "complete",
        phases: [tokened, tokenless].map((htmlId) => ({ kind: "html" as const, op: "create" as const, ok: true, htmlId })),
        createdAt: Date.now() + 2,
        updatedAt: 2,
      });
      return { tokenless, tokened };
    });
    const ann = t.withIdentity(as("ann"));
    // html:getHtmlArtifact
    expect(await ann.query(api.html.getHtmlArtifact, { htmlId: ids.tokenless })).toBeNull();
    const capable = await ann.query(api.html.getHtmlArtifact, { htmlId: ids.tokenless, sandboxedPreview: true });
    expect(capable).toMatchObject({ title: "Old chart", content: "<script>alert(1)</script>" });
    expect(capable?.shortId).toBeUndefined();
    const legacyTokened = await ann.query(api.html.getHtmlArtifact, { htmlId: ids.tokened });
    expect(legacyTokened).toMatchObject({ shortId: "legacyvisual1", content: "<p>chart</p>" });
    expect(await ann.query(api.html.getHtmlArtifact, { htmlId: ids.tokened, sandboxedPreview: true })).toEqual(legacyTokened);
    // threads:getThreadArtifacts
    const legacyList = await ann.query(api.threads.getThreadArtifacts, { threadId });
    expect(legacyList.visualizations.map((h: { title: string }) => h.title)).toEqual(["Options chart"]);
    const capableList = await ann.query(api.threads.getThreadArtifacts, { threadId, sandboxedPreview: true });
    expect(capableList.visualizations.map((h: { title: string; shortId: string | null }) => [h.title, h.shortId]).sort()).toEqual([
      ["Old chart", null],
      ["Options chart", "legacyvisual1"],
    ]);
    // threads:getSharedThread (public share page)
    const viewer = t.withIdentity(as("gus"));
    const legacyShared = await viewer.query(api.threads.getSharedThread, { shareId: "sharenormal1" });
    expect(Object.values(legacyShared!.visualizations).map((h: { title: string }) => h.title)).toEqual(["Options chart"]);
    const capableShared = await viewer.query(api.threads.getSharedThread, { shareId: "sharenormal1", sandboxedPreview: true });
    expect(
      Object.values(capableShared!.visualizations).map((h: { title: string; shortId: string | null }) => [h.title, h.shortId]).sort(),
    ).toEqual([
      ["Old chart", null],
      ["Options chart", "legacyvisual1"],
    ]);
  });
});

describe("legacy tokens on incognito chats", () => {
  test("an old token on an incognito chat no longer redeems or forks", async () => {
    const { t } = await world();
    await t.run(async (ctx) =>
      ctx.db.insert("threads", {
        userId: "ann",
        title: "Scratch",
        createdAt: 1,
        updatedAt: 1,
        incognito: true,
        shareId: "oldincognito1",
      }),
    );
    expect(
      await t.withIdentity(as("gus")).query(api.threads.getSharedThread, { shareId: "oldincognito1" }),
    ).toBeNull();
    expect(
      await failure(
        t.withIdentity(as("gus")).mutation(api.threads.forkSharedThread, { shareId: "oldincognito1" }),
      ),
    ).toContain("This shared conversation isn't available.");
  });

  test("document and visual tokens from an incognito chat don't open; normal chats unchanged", async () => {
    const { t, threadId } = await world();
    const scratch = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", { userId: "ann", title: "Scratch", createdAt: 1, updatedAt: 1, incognito: true });
      const documentId = await ctx.db.insert("documents", {
        threadId: id,
        userId: "ann",
        title: "Notes",
        content: "secret notes",
        hasContent: true,
        status: "complete",
        shortId: "olddocincog1",
        updatedAt: 1,
      });
      await ctx.db.insert("documents", {
        threadId,
        userId: "ann",
        title: "Spec",
        content: "public spec",
        hasContent: true,
        status: "complete",
        shortId: "docnormal001",
        updatedAt: 1,
      });
      await ctx.db.insert("htmlArtifacts", {
        threadId: id,
        userId: "ann",
        kind: "full",
        title: "Chart",
        content: "<p>secret</p>",
        status: "complete",
        shortId: "oldvizincog1",
        updatedAt: 1,
      });
      const legacyDoc = await ctx.db.insert("documents", {
        threadId: id,
        userId: "ann",
        title: "Legacy",
        content: "no token yet",
        hasContent: true,
        status: "complete",
        updatedAt: 1,
      });
      return { id, documentId, legacyDoc };
    });
    for (const who of ["gus", "ann"]) {
      const c = t.withIdentity(as(who));
      expect(await c.query(api.documents.getSharedDocument, { shortId: "olddocincog1" })).toBeNull();
      expect(await c.query(api.html.getSharedArtifact, { shortId: "oldvizincog1" })).toBeNull();
    }
    const signedIn = t.withIdentity(as("gus"));
    expect(await signedIn.query(api.documents.getSharedDocument, { shortId: "docnormal001" })).toMatchObject({ title: "Spec" });
    expect(await signedIn.query(api.html.getSharedArtifact, { shortId: "legacyvisual1" })).toMatchObject({ title: "Options chart" });
    // Anonymous: open in public mode, refused by the gate in invite_only.
    const anonymous = await failure(t.query(api.html.getSharedArtifact, { shortId: "legacyvisual1" }));
    if (process.env.FES_ACCESS_MODE === "invite_only") expect(anonymous).not.toBeNull();
    else expect(anonymous).toBeNull();
    // No new tokens on incognito chats: the panel's mint is refused...
    expect(
      await failure(t.withIdentity(as("ann")).mutation(api.documents.ensureDocumentShareId, { documentId: scratch.legacyDoc })),
    ).toContain("You cannot share an incognito chat.");
    // ...and artifacts created in one get none at creation.
    const assistantId = await t.run(async (ctx) =>
      ctx.db.insert("messages", { threadId: scratch.id, userId: "ann", role: "assistant", content: "", createdAt: 2, updatedAt: 2 }),
    );
    const doc = await t.mutation(internal.documents.openStreamingDocument, {
      threadId: scratch.id,
      userId: "ann",
      assistantId,
      format: "markdown",
    });
    const viz = await t.mutation(internal.html.createStreamingHtml, { threadId: scratch.id, userId: "ann", kind: "full" });
    const normalViz = await t.mutation(internal.html.createStreamingHtml, { threadId, userId: "ann", kind: "full" });
    const rows = await t.run(async (ctx) => ({
      doc: await ctx.db.get((doc as { documentId: Id<"documents"> }).documentId),
      viz: await ctx.db.get(viz.htmlId),
      normalViz: await ctx.db.get(normalViz.htmlId),
    }));
    expect(rows.doc?.shortId).toBeUndefined();
    expect(rows.viz?.shortId).toBeUndefined();
    expect(rows.normalViz?.shortId).toEqual(expect.any(String));
  });
});
