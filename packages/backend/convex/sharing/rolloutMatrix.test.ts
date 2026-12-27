/// <reference types="vite/client" />
import { writeFileSync } from "node:fs";

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Before/after access matrix with FES_THREAD_AUDIENCES off. The same file
   runs unchanged on main and on fes/workspace-sharing-next: it
   seeds with plain table inserts on fields both schemas share and probes
   only public functions both branches export. Each (mode, identity, probe)
   result is normalized (fixture ids become labels, storage URLs, cursors and
   wall-clock times become placeholders) and written as deterministic JSON to
   $ROLLOUT_MATRIX_OUT when set, so the two runs can be diffed. The intended
   difference is the incognito share token, which stops redeeming on the
   sharing branch, along with that chat's document and visual tokens, and
   document and visual tokens whose chat was deleted; the owner's listing of
   the incognito chat's visual loses its shortId. Rerun steps: the
   rollout-matrix README. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BASE = 1_700_000_000_000;
const MODES = ["invite_only", "public"] as const;
const IDENTITIES = ["owner", "member", "stranger", "removed", "admin", "anonymous"] as const;
type Identity = (typeof IDENTITIES)[number];
const SUBJECT: Record<Exclude<Identity, "anonymous">, string> = {
  owner: "ann",
  member: "cat",
  stranger: "gus",
  removed: "rem",
  admin: "user_david",
};
const THREADS = ["normal", "incognito", "foldered", "pinned", "attachment", "shared", "incognitoShared"] as const;
type ThreadName = (typeof THREADS)[number];

// Present only on the sharing branch; gates the sharing-only checks.
const SHARING = "sharingDownloadWindows" in schema.tables;

type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  const seeded = await t.run(async (ctx) => {
    const labels = new Map<string, string>();
    const name = <I extends string>(id: I, label: string): I => {
      labels.set(id, label);
      return id;
    };
    const acme = name(
      await ctx.db.insert("workspaces", { name: "Acme HVAC", ownerUserId: "ann", createdAt: BASE, kind: "company" }),
      "workspace:A",
    );
    const beta = name(
      await ctx.db.insert("workspaces", { name: "Beta Cooling", ownerUserId: "gus", createdAt: BASE, kind: "company" }),
      "workspace:B",
    );
    for (const [workspaceId, userId, role, status] of [
      [acme, "ann", "owner", "active"],
      [acme, "cat", "member", "active"],
      [acme, "rem", "member", "removed"],
      [beta, "gus", "owner", "active"],
    ] as const) {
      name(
        await ctx.db.insert("memberships", {
          workspaceId,
          userId,
          email: `${userId}@example.test`,
          role,
          status,
          createdAt: BASE,
          updatedAt: BASE,
        }),
        `seat:${userId}`,
      );
    }
    const folder = name(
      await ctx.db.insert("folders", { userId: "ann", name: "Quotes", order: 0, createdAt: BASE, updatedAt: BASE }),
      "folder:quotes",
    );
    const storageId = name(
      await ctx.storage.store(new Blob(["unit,qty\nfan motor,2\n"], { type: "text/csv" })),
      "storage:parts",
    );
    const threads = {} as Record<ThreadName, any>;
    for (const [index, thread] of THREADS.entries()) {
      const at = BASE + 1000 * (index + 1);
      threads[thread] = name(
        await ctx.db.insert("threads", {
          userId: "ann",
          title: `Quote ${thread}`,
          createdAt: at,
          updatedAt: at,
          ...(thread === "incognito" || thread === "incognitoShared" ? { incognito: true } : {}),
          ...(thread === "foldered" ? { folderId: folder } : {}),
          ...(thread === "pinned" ? { pinnedAt: at } : {}),
          ...(thread === "shared" ? { shareId: "shrA1" } : {}),
          ...(thread === "incognitoShared" ? { shareId: "shrI1" } : {}),
        }),
        `thread:${thread}`,
      );
      // Three messages each, so a two-item transcript page has a second page.
      for (let m = 0; m < 3; m += 1) {
        const role = m % 2 === 0 ? "user" : "assistant";
        name(
          await ctx.db.insert("messages", {
            threadId: threads[thread],
            userId: "ann",
            role,
            content: `${thread} message ${m}`,
            createdAt: at + m,
            updatedAt: at + m,
            ...(role === "assistant" ? { status: "complete", model: "tier-a" } : {}),
            ...(thread === "attachment" && m === 0
              ? {
                  attachments: [
                    { id: "att_1", name: "parts.csv", size: 22, type: "text/csv", storageId, text: "unit,qty" },
                  ],
                }
              : {}),
          }),
          `message:${thread}#${m}`,
        );
      }
    }
    for (const thread of ["shared", "incognitoShared"] as const) {
      const tag = thread === "shared" ? "A1" : "I1";
      name(
        await ctx.db.insert("documents", {
          threadId: threads[thread],
          userId: "ann",
          title: `Spec ${thread}`,
          content: "# Spec\nFan motor, 2 units.",
          hasContent: true,
          status: "complete",
          shortId: `doc${tag}`,
          updatedAt: BASE,
        }),
        `document:${thread}`,
      );
      name(
        await ctx.db.insert("htmlArtifacts", {
          threadId: threads[thread],
          userId: "ann",
          kind: "full",
          title: `Chart ${thread}`,
          content: "<p>chart</p>",
          status: "complete",
          shortId: `viz${tag}`,
          updatedAt: BASE,
        }),
        `html:${thread}`,
      );
    }
    // A visual from before share tokens, in the normal shared chat: old
    // clients would open it as a raw page, so they stop receiving it.
    name(
      await ctx.db.insert("htmlArtifacts", {
        threadId: threads.shared,
        userId: "ann",
        kind: "full",
        title: "Chart tokenless",
        content: "<p>tokenless</p>",
        status: "complete",
        updatedAt: BASE - 1,
      }),
      "html:tokenless",
    );
    // Each chat's reply has a card for what it made: the share page shows only those.
    for (const thread of ["shared", "incognitoShared"] as const) {
      const rows = (table: string, index = "by_thread"): Promise<any[]> =>
        (ctx.db as any).query(table).withIndex(index, (q: any) => q.eq("threadId", threads[thread])).collect();
      const reply = (await rows("messages", "by_thread_created_at")).find(({ role }) => role === "assistant");
      const card = { op: "create" as const, ok: true };
      await ctx.db.patch(reply._id, {
        phases: [
          ...(await rows("documents")).map(({ _id }) => ({ ...card, kind: "document" as const, documentId: _id })),
          ...(await rows("htmlArtifacts")).map(({ _id }) => ({ ...card, kind: "html" as const, htmlId: _id })),
        ],
      });
    }
    // A document and a visual whose chat was deleted afterwards (missing parent).
    const gone = await ctx.db.insert("threads", { userId: "ann", title: "Gone", createdAt: BASE, updatedAt: BASE });
    name(
      await ctx.db.insert("documents", {
        threadId: gone,
        userId: "ann",
        title: "Spec orphan",
        content: "# Spec\nOrphan.",
        hasContent: true,
        status: "complete",
        shortId: "docO1",
        updatedAt: BASE,
      }),
      "document:orphan",
    );
    name(
      await ctx.db.insert("htmlArtifacts", {
        threadId: gone,
        userId: "ann",
        kind: "full",
        title: "Chart orphan",
        content: "<p>orphan</p>",
        status: "complete",
        shortId: "vizO1",
        updatedAt: BASE,
      }),
      "html:orphan",
    );
    await ctx.db.delete(gone);
    return {
      labels: Object.fromEntries(labels),
      threads,
      folder,
      attachmentMessage: [...labels].find(([, l]) => l === "message:attachment#0")![0],
    };
  });
  return { ...seeded, labels: new Map(Object.entries(seeded.labels)) };
}

function normalize(value: unknown, labels: Map<string, string>, key = ""): unknown {
  if (Array.isArray(value)) return value.map((item) => normalize(item, labels));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [labels.get(k) ?? k, normalize(v, labels, k)]),
    );
  }
  if (typeof value === "string") {
    if (labels.has(value)) return labels.get(value);
    if (/^https?:\/\//.test(value)) return "<url>";
    if (/cursor/i.test(key)) return value ? "<cursor>" : "";
    return value;
  }
  if (typeof value === "number" && (key === "_creationTime" || Math.abs(value - Date.now()) < 86_400_000)) {
    return "<now>";
  }
  return value;
}

function errorCode(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as unknown;
    if (typeof data === "string") return data;
    if (data && typeof data === "object" && "code" in data) return String((data as { code: unknown }).code);
  }
  return (error as Error).message.split("\n")[0]!;
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.page)) return record.page.length === 0;
    if ("documents" in record && "visualizations" in record) {
      return (record.documents as unknown[]).length === 0 && (record.visualizations as unknown[]).length === 0;
    }
  }
  return false;
}

type Outcome = { outcome: "data" | "empty" | "error"; error?: string; digest?: string; value?: unknown };

async function digestOf(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function probe(run: () => Promise<unknown>, labels: Map<string, string>): Promise<Outcome & { raw?: unknown }> {
  try {
    const raw = await run();
    const value = normalize(raw, labels);
    return { outcome: isEmpty(raw) ? "empty" : "data", digest: await digestOf(value), value, raw };
  } catch (error) {
    return { outcome: "error", error: errorCode(error) };
  }
}

beforeEach(() => {
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("FES_OWNER_EMAILS", "david@roopairs.com");
  vi.stubEnv("FES_THREAD_AUDIENCES", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("flag-off access matrix: owners keep everything, nobody else gains anything", async () => {
  const matrix: Record<string, Record<string, Record<string, Outcome>>> = {};
  const rowCounts: Record<string, Record<string, number>> = {};

  for (const mode of MODES) {
    vi.stubEnv("FES_ACCESS_MODE", mode);
    const t = convexTest(schema, modules);
    const { labels, threads, folder, attachmentMessage } = await seed(t);
    const tables = ["memberships", "workspaces", ...(SHARING ? ["sharingDownloadWindows", "adminReadAudit", "teamMembers"] : [])];
    const count = async () =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => [table, (await t.run(async (ctx) => (ctx.db.query(table as any) as any).collect())).length]),
        ),
      ) as Record<string, number>;
    const before = await count();
    matrix[mode] = {};

    for (const who of IDENTITIES) {
      const c = who === "anonymous" ? t : t.withIdentity({ subject: SUBJECT[who], issuer: ISSUER, tokenIdentifier: `${ISSUER}|${SUBJECT[who]}` });
      const row: Record<string, Outcome & { raw?: unknown }> = {};
      const page = (numItems: number, cursor: string | null = null) => ({ numItems, cursor });
      for (const thread of THREADS) {
        const threadId = threads[thread];
        const first = await probe(() => c.query(api.messages.listPage, { threadId, paginationOpts: page(2) }), labels);
        row[`messages:listPage[1] ${thread}`] = first;
        const cursor = (first.raw as { continueCursor?: string } | undefined)?.continueCursor;
        row[`messages:listPage[2] ${thread}`] =
          first.outcome === "error" || !cursor
            ? { outcome: "error", error: "SKIPPED_NO_PAGE_1" }
            : await probe(() => c.query(api.messages.listPage, { threadId, paginationOpts: page(2, cursor) }), labels);
        row[`messages:listForThread ${thread}`] = await probe(() => c.query(api.messages.listForThread, { threadId }), labels);
        row[`messages:listAttachmentsPage ${thread}`] = await probe(
          () => c.query(api.messages.listAttachmentsPage, { threadId, paginationOpts: page(10) }),
          labels,
        );
        row[`threads:getThreadArtifacts ${thread}`] = await probe(() => c.query(api.threads.getThreadArtifacts, { threadId }), labels);
        // Sandbox-aware clients only (unknown argument on main).
        row[`threads:getThreadArtifacts[capable] ${thread}`] = await probe(
          () => c.query(api.threads.getThreadArtifacts, { threadId, sandboxedPreview: true } as never),
          labels,
        );
        row[`agents:threadAgent ${thread}`] = await probe(() => c.query(api.agents.threadAgent, { threadId }), labels);
        row[`messageQueue:listForThread ${thread}`] = await probe(() => c.query(api.messageQueue.listForThread, { threadId }), labels);
      }
      row["threads:listPage"] = await probe(() => c.query(api.threads.listPage, { paginationOpts: page(20) }), labels);
      row["threads:listFolderPage"] = await probe(
        () => c.query(api.threads.listFolderPage, { folderId: folder, paginationOpts: page(20) }),
        labels,
      );
      for (const thread of THREADS) {
        row[`threads:getForCurrentUser ${thread}`] = await probe(
          () => c.query(api.threads.getForCurrentUser, { threadId: threads[thread] }),
          labels,
        );
      }
      row["threads:getManyForCurrentUser"] = await probe(
        () => c.query(api.threads.getManyForCurrentUser, { threadIds: THREADS.map((n) => threads[n]) }),
        labels,
      );
      row["threads:searchTitles"] = await probe(() => c.query(api.threads.searchTitles, { query: "quote" }), labels);
      row["threads:getSharedThread shared"] = await probe(() => c.query(api.threads.getSharedThread, { shareId: "shrA1" }), labels);
      row["threads:getSharedThread incognitoShared"] = await probe(
        () => c.query(api.threads.getSharedThread, { shareId: "shrI1" }),
        labels,
      );
      for (const shareTag of ["shared", "incognitoShared"] as const) {
        row[`threads:getSharedThread[capable] ${shareTag}`] = await probe(
          () => c.query(api.threads.getSharedThread, { shareId: shareTag === "shared" ? "shrA1" : "shrI1", sandboxedPreview: true } as never),
          labels,
        );
      }
      for (const htmlTag of ["shared", "incognitoShared", "tokenless", "orphan"] as const) {
        const htmlId = [...labels].find(([, l]) => l === `html:${htmlTag}`)![0] as never;
        row[`html:getHtmlArtifact ${htmlTag}`] = await probe(() => c.query(api.html.getHtmlArtifact, { htmlId }), labels);
        row[`html:getHtmlArtifact[capable] ${htmlTag}`] = await probe(
          () => c.query(api.html.getHtmlArtifact, { htmlId, sandboxedPreview: true } as never),
          labels,
        );
      }
      row["documents:getSharedDocument shared"] = await probe(() => c.query(api.documents.getSharedDocument, { shortId: "docA1" }), labels);
      row["documents:getSharedDocument incognitoShared"] = await probe(
        () => c.query(api.documents.getSharedDocument, { shortId: "docI1" }),
        labels,
      );
      row["html:getSharedArtifact shared"] = await probe(() => c.query(api.html.getSharedArtifact, { shortId: "vizA1" }), labels);
      row["html:getSharedArtifact incognitoShared"] = await probe(
        () => c.query(api.html.getSharedArtifact, { shortId: "vizI1" }),
        labels,
      );
      row["documents:getSharedDocument orphan"] = await probe(() => c.query(api.documents.getSharedDocument, { shortId: "docO1" }), labels);
      row["html:getSharedArtifact orphan"] = await probe(() => c.query(api.html.getSharedArtifact, { shortId: "vizO1" }), labels);
      // The reader download route: closed for everyone while the flag is off
      // (on core-next the route doesn't exist, which is also a 404).
      for (const method of ["GET", "HEAD"]) {
        const response = await c.fetch(`/sharing/attachment?messageId=${attachmentMessage}&attachmentId=att_1`, { method });
        row[`http:${method} /sharing/attachment`] = { outcome: response.status === 200 ? "data" : "error", error: String(response.status) };
      }
      for (const result of Object.values(row)) delete result.raw;
      matrix[mode][who] = row;
    }

    const after = await count();
    // Reads never enroll anyone or write rows (seats, workspaces, download
    // quota, admin read audit, team rows on the sharing branch).
    expect(after).toEqual(before);
    rowCounts[mode] = Object.fromEntries(["memberships", "workspaces"].map((table) => [table, after[table]!]));
  }

  // Inline expectations, the same on both branches except the intended one.
  for (const mode of MODES) {
    for (const who of IDENTITIES) {
      for (const [probeName, result] of Object.entries(matrix[mode]![who]!)) {
        const where = `${mode} ${who} ${probeName}`;
        if (probeName.startsWith("http:")) {
          expect(result.error, where).toBe("404");
          continue;
        }
        if (probeName.includes("[capable]") && !SHARING) {
          // main has no sandboxedPreview argument.
          expect(result.outcome, where).toBe("error");
          continue;
        }
        const sharedToken = /getShared/.test(probeName);
        const anonymousGated = who === "anonymous" || (mode === "invite_only" && who === "removed");
        if (sharedToken) {
          const incognito = probeName.endsWith("incognitoShared") || probeName.endsWith("orphan");
          if (mode === "invite_only" && anonymousGated) {
            expect(result.outcome, where).toBe("error");
          } else if (incognito) {
            // The intended change: thread, document and visual tokens from an
            // incognito chat stop redeeming, and so do document and visual
            // tokens whose chat no longer exists.
            expect(result.outcome, where).toBe(SHARING ? "empty" : "data");
          } else {
            // Tokens on normal chats are unchanged by this branch.
            expect(result.outcome, where).toBe("data");
          }
          continue;
        }
        if (who === "owner") {
          expect(result.outcome, where).not.toBe("error");
          continue;
        }
        // Nobody but the owner sees any of the owner's chat data.
        expect(result.outcome, where).not.toBe("data");
      }
    }
    // The owner's own reads carry data where there is data.
    const owner = matrix[mode]!.owner!;
    for (const thread of THREADS) {
      expect(owner[`messages:listPage[1] ${thread}`]!.outcome).toBe("data");
      expect(owner[`messages:listPage[2] ${thread}`]!.outcome).toBe("data");
      expect(owner[`messages:listForThread ${thread}`]!.outcome).toBe("data");
    }
    expect(owner["messages:listAttachmentsPage attachment"]!.outcome).toBe("data");
    expect(owner["threads:getThreadArtifacts shared"]!.outcome).toBe("data");
    expect(owner["threads:listPage"]!.outcome).toBe("data");
    expect(owner["threads:listFolderPage"]!.outcome).toBe("data");
    expect(owner["threads:getManyForCurrentUser"]!.outcome).toBe("data");
    expect(owner["threads:getForCurrentUser incognito"]!.outcome).toBe("empty");
    type Listed = { visualizations: Array<{ shortId: string | null; title: string }> };
    const titles = (probeName: string, from = owner) => {
      const value = from[probeName]!.value as Listed | null;
      return value ? Object.values(value.visualizations).map((h) => `${h.title}=${h.shortId ?? "null"}`).sort() : null;
    };
    // Old clients (no capability): an incognito chat's visual and a tokenless
    // visual are withheld on the sharing branch; tokened visuals unchanged.
    expect(titles("threads:getThreadArtifacts incognitoShared")).toEqual(SHARING ? [] : ["Chart incognitoShared=vizI1"]);
    expect(titles("threads:getThreadArtifacts shared")).toEqual(
      SHARING ? ["Chart shared=vizA1"] : ["Chart shared=vizA1", "Chart tokenless=null"],
    );
    expect(titles("threads:getSharedThread shared")).toEqual(
      SHARING ? ["Chart shared=vizA1"] : ["Chart shared=vizA1", "Chart tokenless=null"],
    );
    expect(owner["html:getHtmlArtifact shared"]!.outcome).toBe("data");
    expect(owner["html:getHtmlArtifact incognitoShared"]!.outcome).toBe(SHARING ? "empty" : "data");
    expect(owner["html:getHtmlArtifact tokenless"]!.outcome).toBe(SHARING ? "empty" : "data");
    expect(owner["html:getHtmlArtifact orphan"]!.outcome).toBe(SHARING ? "empty" : "data");
    if (SHARING) {
      // Sandbox-aware clients keep the content; links only where they work.
      expect(titles("threads:getThreadArtifacts[capable] incognitoShared")).toEqual(["Chart incognitoShared=null"]);
      expect(titles("threads:getThreadArtifacts[capable] shared")).toEqual(["Chart shared=vizA1", "Chart tokenless=null"]);
      expect(titles("threads:getSharedThread[capable] shared")).toEqual(["Chart shared=vizA1", "Chart tokenless=null"]);
      expect(owner["html:getHtmlArtifact[capable] incognitoShared"]!.value).toMatchObject({ shortId: null, content: "<p>chart</p>" });
      expect(owner["html:getHtmlArtifact[capable] tokenless"]!.value).toMatchObject({ content: "<p>tokenless</p>" });
      expect(owner["html:getHtmlArtifact[capable] shared"]!.value).toEqual(owner["html:getHtmlArtifact shared"]!.value);
      expect(owner["html:getHtmlArtifact[capable] orphan"]!.outcome).toBe("empty");
    }
  }

  const out = process.env.ROLLOUT_MATRIX_OUT;
  if (out) writeFileSync(out, `${JSON.stringify({ matrix, rowCounts }, null, 2)}\n`);
  // 840 cells: over vitest's 5s default on a cold start.
}, 60_000);
