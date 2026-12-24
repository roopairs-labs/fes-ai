/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import streaming from "@convex-dev/persistent-text-streaming/test";
import {
  handleUpload,
  MAX_OPEN_UPLOAD_TICKETS,
  readBounded,
  SWEEP_BATCH,
  SWEEP_INTERVAL_MINUTES,
  MAX_UPLOAD_BYTES,
  UPLOAD_CLAIM_WINDOW_MS,
  QUEUE_SCAN_MAX_ROWS,
  REFERENCE_DELETES_IN_THIS_BUILD,
  referenceDeletesEnabled,
  UPLOAD_PATH,
  UPLOAD_TICKET_TTL_MS,
  storeThenRegister,
} from "./ownership";
import { TRACKING_HEALTH_PAGE } from "./migrate";

/* Storage provenance: every storage id a client names must be the caller's
   own upload, recorded server side by the upload route that
   generateUploadUrl points at. A stranger naming someone else's id is
   refused everywhere, and deletes never remove someone else's file. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
type T = ReturnType<typeof setup>;
function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}

const DAY = 24 * 60 * 60 * 1000;

async function code(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data;
    return data?.code ?? `UNCODED: ${(error as Error).message}`;
  }
}

async function seats(t: T) {
  await t.run(async (ctx) => {
    if ((await ctx.db.query("memberships").first()) !== null) return;
    // Seats for everyone, so the suite means the same in public and
    // invite_only mode.
    for (const userId of ["ann", "gus"]) {
      const workspaceId = await ctx.db.insert("workspaces", {
        name: `${userId} co`,
        ownerUserId: userId,
        createdAt: 1,
        kind: "company",
      });
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role: "owner",
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      });
    }
  });
}

/** The path and query of an upload URL, for t.fetch. */
function routeOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

async function post(t: T, url: string, body = "quote.pdf bytes", type = "application/pdf") {
  return await t.fetch(routeOf(url), { method: "POST", headers: { "Content-Type": type }, body });
}

/** What every client does today (old tabs included): get a URL, POST the file. */
async function uploadAs(
  t: T,
  userId: string,
  via: "attachment" | "branding" = "attachment",
): Promise<Id<"_storage">> {
  await seats(t);
  const who = t.withIdentity(as(userId));
  const url =
    via === "attachment"
      ? await who.mutation(api.messages.generateAttachmentUploadUrl, {})
      : await who.mutation(api.integrations.generateUploadUrl, {});
  const response = await post(t, url);
  expect(response.status).toBe(200);
  const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
  return storageId;
}

/** A file stored with no upload record (before this shipped, or a raw storage URL). */
async function unrecorded(t: T): Promise<Id<"_storage">> {
  await seats(t);
  return await t.run(async (ctx) => ctx.storage.store(new Blob(["old bytes"], { type: "application/pdf" })));
}

const attachment = (storageId: Id<"_storage">) => ({
  id: "att_1",
  name: "quote.pdf",
  size: 15,
  type: "application/pdf",
  storageId,
});

async function uploadRows(t: T) {
  return await t.run(async (ctx) => ctx.db.query("uploads").collect());
}

async function exists(t: T, storageId: Id<"_storage">) {
  return (await t.run(async (ctx) => ctx.db.system.get(storageId))) !== null;
}

async function userMessages(t: T, userId: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((m) => m.role === "user" && m.userId === userId),
  );
}

const integrationArgs = (logoId: Id<"_storage">, bannerId?: Id<"_storage">) => ({
  name: "Quotes",
  author: "Ann",
  logoId,
  ...(bannerId ? { bannerId } : {}),
  mcpUrl: "https://mcp.example.com/mcp",
  authMode: "none" as const,
  tools: [{ name: "quote", description: "Price a job", completed: "Priced the job" }],
});

const skillArgs = (logoId: Id<"_storage">, bannerId?: Id<"_storage">) => ({
  name: "Quoting",
  author: "Ann",
  logoId,
  ...(bannerId ? { bannerId } : {}),
  instructions: "Price the job.",
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("upload route (server-side registration)", () => {
  test("old client sequence: generateAttachmentUploadUrl, POST, send works with no other call", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    expect(await uploadRows(t)).toEqual([expect.objectContaining({ storageId, userId: "ann" })]);
    expect((await uploadRows(t))[0]?.attachedAt).toBeUndefined();
    const ann = t.withIdentity(as("ann"));
    await ann.mutation(api.messages.sendUserMessage, { content: "price this", attachments: [attachment(storageId)] });
    await ann.mutation(api.messages.sendUserMessage, { content: "and again", attachments: [attachment(storageId)] });
    expect(await userMessages(t, "ann")).toHaveLength(2);
    expect((await uploadRows(t))[0]?.attachedAt).toEqual(expect.any(Number));
    const meta = await t.run(async (ctx) => ctx.db.system.get(storageId));
    expect(meta?.contentType).toBe("application/pdf");
  });

  test("the URL keeps the legacy shape and the route answers CORS preflight", async () => {
    const t = setup();
    await seats(t);
    const url = await t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {});
    expect(typeof url).toBe("string");
    expect(new URL(url).pathname).toBe(UPLOAD_PATH);
    const preflight = await t.fetch(routeOf(url), { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
  });

  test("a ticket is one use, expires, and a made-up one is refused; nothing is stored", async () => {
    const t = setup();
    await seats(t);
    const ann = t.withIdentity(as("ann"));
    const url = await ann.mutation(api.messages.generateAttachmentUploadUrl, {});
    expect((await post(t, url)).status).toBe(200);
    expect((await post(t, url)).status).toBe(403);
    expect((await t.fetch(`${UPLOAD_PATH}?ticket=made-up`, { method: "POST", body: "x" })).status).toBe(403);
    expect((await t.fetch(UPLOAD_PATH, { method: "POST", body: "x" })).status).toBe(403);
    const late = await ann.mutation(api.messages.generateAttachmentUploadUrl, {});
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + UPLOAD_TICKET_TTL_MS + 1000);
    expect((await post(t, late)).status).toBe(403);
    expect(await uploadRows(t)).toHaveLength(1);
  });

  test("a body over the cap is refused", async () => {
    const t = setup();
    await seats(t);
    const url = await t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {});
    const response = await post(t, url, "x".repeat(MAX_UPLOAD_BYTES + 1));
    expect(response.status).toBe(413);
    expect(await uploadRows(t)).toHaveLength(0);
  });

  test("a chunked body with no length is counted while reading: over the cap is 413, under is stored", async () => {
    const t = setup();
    await seats(t);
    const ann = t.withIdentity(as("ann"));
    const chunked = (bytes: number) => {
      let sent = 0;
      const chunk = new Uint8Array(1024 * 1024);
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= bytes) return controller.close();
          const size = Math.min(chunk.byteLength, bytes - sent);
          sent += size;
          controller.enqueue(chunk.subarray(0, size));
        },
      });
    };
    for (const [bytes, status] of [
      [MAX_UPLOAD_BYTES + 1, 413],
      [3 * 1024 * 1024, 200],
    ] as const) {
      const url = await ann.mutation(api.messages.generateAttachmentUploadUrl, {});
      const request = new Request(`https://upload.test${routeOf(url)}`, {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: chunked(bytes),
        duplex: "half",
      } as RequestInit);
      expect(request.headers.get("content-length")).toBeNull();
      const response = await t.fetch(routeOf(url), {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: request.body,
        duplex: "half",
      } as RequestInit);
      expect(response.status).toBe(status);
    }
    expect(await uploadRows(t)).toHaveLength(1);
    const stored = await t.run(async (ctx) => ctx.db.system.query("_storage").collect());
    expect(stored.map((file) => file.size)).toEqual([3 * 1024 * 1024]);
  });

  test("reading stops at the cap: a huge unlabelled stream is never read past cap + one chunk", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const request = new Request(`https://upload.test${UPLOAD_PATH}`, {
      method: "POST",
      body: endless,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readBounded(request, MAX_UPLOAD_BYTES)).toBeNull();
    expect(pulled).toBeLessThanOrEqual(MAX_UPLOAD_BYTES + 3 * chunk.byteLength);
    // The whole route answers 413 for it without storing anything.
    const stores: unknown[] = [];
    const response = await handleUpload(
      {
        spend: async () => "ann",
        store: async (file) => {
          stores.push(file);
          return "x" as Id<"_storage">;
        },
        record: async () => {},
        orphan: async () => {},
        discard: async () => {},
      },
      new Request(`https://upload.test${UPLOAD_PATH}?ticket=abc`, {
        method: "POST",
        body: new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(chunk) }),
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(stores).toHaveLength(0);
  });

  test("two redemptions of one ticket at once: exactly one stores a file", async () => {
    const t = setup();
    await seats(t);
    const url = await t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {});
    const statuses = (await Promise.all([post(t, url), post(t, url)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 403]);
    expect(await uploadRows(t)).toHaveLength(1);
    expect(await t.run(async (ctx) => ctx.db.system.query("_storage").collect())).toHaveLength(1);
  });

  test("a member removed after getting the URL can't redeem it (invite_only)", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    try {
      const t = setup();
      await seats(t);
      const url = await t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {});
      await t.run(async (ctx) => {
        const seat = await ctx.db
          .query("memberships")
          .withIndex("by_user_status", (q) => q.eq("userId", "ann").eq("status", "active"))
          .first();
        await ctx.db.patch(seat!._id, { status: "removed" });
      });
      expect((await post(t, url)).status).toBe(403);
      expect(await uploadRows(t)).toHaveLength(0);
      expect(await t.run(async (ctx) => ctx.db.system.query("_storage").collect())).toHaveLength(0);
      // Recording also re-checks, for access that ends while the body streams in.
      const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["x"])));
      expect(
        await code(t.mutation(internal.uploads.ownership.recordUpload, { storageId, userId: "ann" })),
      ).toBe("NOT_A_MEMBER");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("a stored file that can't be recorded gets a sweepable row, then is deleted; a failed delete still answers", async () => {
    const stored: string[] = [];
    const discarded: string[] = [];
    const steps: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = (discardFails: boolean) => ({
      spend: async () => "ann",
      store: async () => {
        const id = `file_${stored.length}` as Id<"_storage">;
        stored.push(id);
        return id;
      },
      record: async () => {
        throw new Error("write conflict");
      },
      orphan: async (id: Id<"_storage">, userId: string) => {
        steps.push(`orphan ${id} ${userId}`);
      },
      discard: async (id: Id<"_storage">) => {
        steps.push(`discard ${id}`);
        discarded.push(id);
        if (discardFails) throw new Error("storage down");
      },
    });
    const request = () =>
      new Request(`https://upload.test${UPLOAD_PATH}?ticket=abc`, { method: "POST", body: "bytes" });
    expect((await handleUpload(deps(false), request())).status).toBe(500);
    expect((await handleUpload(deps(true), request())).status).toBe(500);
    expect(discarded).toEqual(stored);
    expect(stored).toHaveLength(2);
    // The sweepable row is written before the delete is tried.
    expect(steps).toEqual(["orphan file_0 ann", "discard file_0", "orphan file_1 ann", "discard file_1"]);
  });

  test("the row for a file that couldn't be recorded is never claimable, and the next sweep deletes the file", async () => {
    const t = setup();
    const storageId = await unrecorded(t);
    await t.mutation(internal.uploads.ownership.recordOrphanUpload, { storageId, userId: "ann" });
    expect(
      await code(
        t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
          content: "send it",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("UPLOAD_EXPIRED");
    await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(await exists(t, storageId)).toBe(false);
    expect(await uploadRows(t)).toHaveLength(0);
  });

  test("signed-out callers get no URL, and open tickets per person are capped", async () => {
    const t = setup();
    await seats(t);
    expect(await code(t.mutation(api.messages.generateAttachmentUploadUrl, {}))).not.toBeNull();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_OPEN_UPLOAD_TICKETS; i++) {
        await ctx.db.insert("uploadTickets", { userId: "ann", tokenHash: `h${i}`, expiresAt: Date.now() + 60_000 });
      }
    });
    expect(
      await code(t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {})),
    ).toBe("UPLOAD_LIMIT");
    // Someone else is unaffected.
    expect(await code(t.withIdentity(as("gus")).mutation(api.integrations.generateUploadUrl, {}))).toBeNull();
  });

  test("expired tickets don't count toward the cap", async () => {
    const t = setup();
    await seats(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_OPEN_UPLOAD_TICKETS; i++) {
        await ctx.db.insert("uploadTickets", { userId: "ann", tokenHash: `old${i}`, expiresAt: Date.now() - 1 });
      }
    });
    expect(await code(t.withIdentity(as("ann")).mutation(api.messages.generateAttachmentUploadUrl, {}))).toBeNull();
  });

  test("the file belongs to whoever the ticket was issued to, not whoever POSTs it", async () => {
    const t = setup();
    const gusFile = await uploadAs(t, "gus", "branding");
    expect(
      await code(
        t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
          content: "not mine",
          attachments: [attachment(gusFile)],
        }),
      ),
    ).toBe("UPLOAD_NOT_AVAILABLE");
  });
});

describe("a stranger naming another user's storage id is refused everywhere", () => {
  async function setupWithAnnFile() {
    const t = setup();
    const annFile = await uploadAs(t, "ann");
    const gusLogo = await uploadAs(t, "gus", "branding");
    return { t, annFile, gusLogo, gus: t.withIdentity(as("gus")) };
  }

  test("message send", async () => {
    const { t, annFile, gus } = await setupWithAnnFile();
    expect(
      await code(gus.mutation(api.messages.sendUserMessage, { content: "steal", attachments: [attachment(annFile)] })),
    ).toBe("UPLOAD_NOT_AVAILABLE");
    expect(await userMessages(t, "gus")).toHaveLength(0);
  });

  test("queued message", async () => {
    const { t, annFile, gus } = await setupWithAnnFile();
    const gusThread = await t.run(async (ctx) =>
      ctx.db.insert("threads", { userId: "gus", title: "Mine", createdAt: 1, updatedAt: 1 }),
    );
    expect(
      await code(
        gus.mutation(api.messageQueue.enqueue, {
          threadId: gusThread,
          content: "steal",
          attachments: [attachment(annFile)],
        }),
      ),
    ).toBe("UPLOAD_NOT_AVAILABLE");
    expect(await t.run(async (ctx) => ctx.db.query("queuedMessages").collect())).toHaveLength(0);
  });

  test("document conversion and voice transcription", async () => {
    const { t, annFile, gus } = await setupWithAnnFile();
    expect(await code(gus.action(api.attachmentMarkdown.convert, { storageId: annFile, name: "quote.pdf" }))).toBe(
      "UPLOAD_NOT_AVAILABLE",
    );
    expect(await code(gus.action(api.transcription.transcribe, { clip: annFile, mimeType: "audio/webm" }))).toBe(
      "UPLOAD_NOT_AVAILABLE",
    );
    expect(await exists(t, annFile)).toBe(true);
  });

  test("integration logo and banner, on create and update", async () => {
    const { t, annFile, gusLogo, gus } = await setupWithAnnFile();
    expect(await code(gus.mutation(api.integrations.create, integrationArgs(annFile)))).toBe("UPLOAD_NOT_AVAILABLE");
    expect(await code(gus.mutation(api.integrations.create, integrationArgs(gusLogo, annFile)))).toBe(
      "UPLOAD_NOT_AVAILABLE",
    );
    const { id } = await gus.mutation(api.integrations.create, integrationArgs(gusLogo));
    expect(await code(gus.mutation(api.integrations.update, { id, ...integrationArgs(annFile) }))).toBe(
      "UPLOAD_NOT_AVAILABLE",
    );
    expect(
      await code(gus.mutation(api.integrations.update, { id, ...integrationArgs(gusLogo), bannerId: annFile })),
    ).toBe("UPLOAD_NOT_AVAILABLE");
    // Keeping the file already on the row needs no new claim.
    expect(await code(gus.mutation(api.integrations.update, { id, ...integrationArgs(gusLogo) }))).toBeNull();
    expect(await exists(t, annFile)).toBe(true);
  });

  test("skill logo and banner, on create and update", async () => {
    const { t, annFile, gusLogo, gus } = await setupWithAnnFile();
    expect(await code(gus.mutation(api.skills.create, skillArgs(annFile)))).toBe("UPLOAD_NOT_AVAILABLE");
    expect(await code(gus.mutation(api.skills.create, skillArgs(gusLogo, annFile)))).toBe("UPLOAD_NOT_AVAILABLE");
    const { id } = (await gus.mutation(api.skills.create, skillArgs(gusLogo))) as { id: Id<"skills"> };
    expect(await code(gus.mutation(api.skills.update, { id, ...skillArgs(annFile) }))).toBe("UPLOAD_NOT_AVAILABLE");
    expect(await code(gus.mutation(api.skills.update, { id, ...skillArgs(gusLogo), bannerId: annFile }))).toBe(
      "UPLOAD_NOT_AVAILABLE",
    );
    expect(await exists(t, annFile)).toBe(true);
  });

  test("a file with no upload record can't be claimed by anyone", async () => {
    const t = setup();
    const old = await unrecorded(t);
    for (const userId of ["ann", "gus"]) {
      expect(
        await code(
          t.withIdentity(as(userId)).mutation(api.messages.sendUserMessage, {
            content: "old id",
            attachments: [attachment(old)],
          }),
        ),
      ).toBe("UPLOAD_NOT_AVAILABLE");
    }
    expect(await uploadRows(t)).toHaveLength(0);
  });

  test("a generated image is its chat owner's and can't be claimed by another member", async () => {
    const t = setup();
    const storageId = await unrecorded(t);
    const assistant = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Art", createdAt: 1, updatedAt: 1 });
      return await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "done",
        status: "complete",
        createdAt: 3,
        updatedAt: 3,
      });
    });
    await t.mutation(internal.inference.attachGeneratedImage, {
      assistantId: assistant,
      attachment: { id: "img_1", name: "generated-image.png", size: 3, type: "image/png", storageId },
    });
    expect(await uploadRows(t)).toEqual([expect.objectContaining({ storageId, userId: "ann" })]);
    expect(
      await code(
        t.withIdentity(as("gus")).mutation(api.messages.sendUserMessage, {
          content: "steal",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("UPLOAD_NOT_AVAILABLE");
  });
});

describe("claim window and deleted files", () => {
  test("a never attached upload expires for its owner after the window; an attached one doesn't", async () => {
    const t = setup();
    const draft = await uploadAs(t, "ann");
    const sent = await uploadAs(t, "ann");
    const ann = t.withIdentity(as("ann"));
    await ann.mutation(api.messages.sendUserMessage, { content: "now", attachments: [attachment(sent)] });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + UPLOAD_CLAIM_WINDOW_MS + 60_000);
    expect(
      await code(ann.mutation(api.messages.sendUserMessage, { content: "late", attachments: [attachment(draft)] })),
    ).toBe("UPLOAD_EXPIRED");
    expect(
      await code(ann.mutation(api.messages.sendUserMessage, { content: "again", attachments: [attachment(sent)] })),
    ).toBeNull();
  });

  test("a recorded file that was deleted is refused", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    await t.run(async (ctx) => ctx.storage.delete(storageId));
    expect(
      await code(
        t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
          content: "gone",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("UPLOAD_NOT_AVAILABLE");
  });

  test("conversion reads the owner's file without marking it attached", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    await t.withIdentity(as("ann")).mutation(internal.uploads.ownership.claimForCaller, { storageIds: [storageId] });
    expect((await uploadRows(t))[0]?.attachedAt).toBeUndefined();
    expect(await code(t.mutation(internal.uploads.ownership.claimForCaller, { storageIds: [storageId] }))).toBe(
      "NOT_SIGNED_IN",
    );
  });

  test("an attachment with inline data or an external url and no storage id is refused; one with neither is untouched", async () => {
    const t = setup();
    await seats(t);
    // A file is only ever its storage id (clientAttachments): nothing the
    // client says about where a file lives is kept or fetched.
    for (const source of [{ data: "AAAA" }, { url: "https://example.com/a.png" }]) {
      await expect(
        t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
          content: "inline",
          attachments: [{ id: "att_2", name: "a.png", size: 3, type: "image/png", ...source }],
        }),
      ).rejects.toThrow("That file isn't available. Attach it again.");
    }
    expect(await userMessages(t, "ann")).toHaveLength(0);
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "notes",
      attachments: [{ id: "att_3", name: "notes.txt", size: 5, type: "text/plain", text: "hello" }],
    });
    expect(await uploadRows(t)).toHaveLength(0);
    expect(await userMessages(t, "ann")).toHaveLength(1);
  });
});

describe("deletes never remove someone else's file", () => {
  test("transcription", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    expect(await t.withIdentity(as("gus")).mutation(internal.uploads.ownership.deleteOwnedFile, { storageId })).toBe(
      false,
    );
    expect(await exists(t, storageId)).toBe(true);
    expect(await t.withIdentity(as("ann")).mutation(internal.uploads.ownership.deleteOwnedFile, { storageId })).toBe(
      true,
    );
    expect(await exists(t, storageId)).toBe(false);
  });

  test("an incognito purge", async () => {
    const t = setup();
    const gusFile = await uploadAs(t, "gus");
    const threadId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Scratch",
        createdAt: 1,
        updatedAt: 1,
        incognito: true,
      });
      // A row written before the send check existed.
      await ctx.db.insert("messages", {
        threadId: id,
        userId: "ann",
        role: "user",
        content: "x",
        createdAt: 2,
        updatedAt: 2,
        attachments: [attachment(gusFile)],
      });
      return id;
    });
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId });
    expect(await t.run(async (ctx) => ctx.db.get(threadId))).toBeNull();
    expect(await exists(t, gusFile)).toBe(true);
  });

  test("integration and skill rows written before the check: remove and replace keep the other person's file", async () => {
    const t = setup();
    const annFile = await uploadAs(t, "ann");
    const annBanner = await uploadAs(t, "ann");
    const gusLogo = await uploadAs(t, "gus", "branding");
    const gusOwnLogo = await uploadAs(t, "gus", "branding");
    const gus = t.withIdentity(as("gus"));
    const { id: integrationId } = await gus.mutation(api.integrations.create, integrationArgs(gusLogo));
    const { id: skillId } = (await gus.mutation(api.skills.create, skillArgs(gusOwnLogo))) as { id: Id<"skills"> };
    // Simulate rows saved before this check, pointing at ann's files.
    await t.run(async (ctx) => {
      await ctx.db.patch(integrationId, { logoId: annFile, bannerId: annBanner });
      await ctx.db.patch(skillId, { logoId: annFile, bannerId: annBanner });
    });
    const replacement = await uploadAs(t, "gus", "branding");
    await gus.mutation(api.skills.update, { id: skillId, ...skillArgs(replacement), clearBanner: true });
    await gus.mutation(api.integrations.remove, { id: integrationId });
    await gus.mutation(api.skills.remove, { id: skillId });
    expect(await exists(t, annFile)).toBe(true);
    expect(await exists(t, annBanner)).toBe(true);
    // A replaced or removed logo keeps its bytes (convex-standard section 8).
    expect(await exists(t, replacement)).toBe(true);
  });

  test("an admin removing a store listing keeps a file recorded as someone else's", async () => {
    const t = setup();
    const annFile = await uploadAs(t, "ann");
    const gusLogo = await uploadAs(t, "gus", "branding");
    const { id } = await t.withIdentity(as("gus")).mutation(api.integrations.create, integrationArgs(gusLogo));
    await t.run(async (ctx) => ctx.db.patch(id, { bannerId: annFile }));
    const admin = t.withIdentity({ ...as("root"), role: "admin" });
    await admin.mutation(internal.composio.removeListing, { id });
    expect(await t.run(async (ctx) => ctx.db.get(id))).toBeNull();
    expect(await exists(t, gusLogo)).toBe(true);
    expect(await exists(t, annFile)).toBe(true);
  });
});

describe("orphan sweep", () => {
  test("hourly sweep capacity is above one person's hourly upload cap", () => {
    const runsPerHour = 60 / SWEEP_INTERVAL_MINUTES;
    // A ticket lasts one hour, so the cap is uploads per person per hour.
    expect(UPLOAD_TICKET_TTL_MS).toBe(60 * 60 * 1000);
    expect(SWEEP_BATCH * runsPerHour).toBeGreaterThan(MAX_OPEN_UPLOAD_TICKETS);
    // With margin: at least twice one person's cap.
    expect(SWEEP_BATCH * runsPerHour).toBeGreaterThanOrEqual(2 * MAX_OPEN_UPLOAD_TICKETS);
  });

  test("deletes never attached uploads past the window and old tickets, keeps the rest, bounded per run", async () => {
    const t = setup();
    const orphan = await uploadAs(t, "ann");
    const sent = await uploadAs(t, "ann");
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "keep",
      attachments: [attachment(sent)],
    });
    const fresh = await t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["new"]));
      await ctx.db.insert("uploads", { storageId: id, userId: "ann", claimedAt: Date.now() + 2 * DAY });
      return id;
    });
    // SWEEP_BATCH + 50 more orphans, to check the batch bound.
    await t.run(async (ctx) => {
      for (let i = 0; i < SWEEP_BATCH + 50; i++) {
        const id = await ctx.storage.store(new Blob([`o${i}`]));
        await ctx.db.insert("uploads", { storageId: id, userId: "gus", claimedAt: 1 });
      }
    });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + UPLOAD_CLAIM_WINDOW_MS + 60_000);
    const first = await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(first.files).toBe(SWEEP_BATCH);
    expect(first.tickets).toBeGreaterThan(0);
    const second = await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(second.files).toBe(51);
    expect(await exists(t, orphan)).toBe(false);
    expect(await exists(t, sent)).toBe(true);
    expect(await exists(t, fresh)).toBe(true);
    expect((await uploadRows(t)).map((row) => row.storageId).sort()).toEqual([sent, fresh].sort());
    expect(await t.run(async (ctx) => ctx.db.query("uploadTickets").collect())).toHaveLength(0);
  });
});

describe("legacy flows that reuse a file already in the chat", () => {
  test.each(["recorded", "unrecorded (pre-ship)"])(
    "edit, retry and branch still work on a chat with an older %s file",
    async (kind) => {
      const t = setup();
      const storageId = kind === "recorded" ? await uploadAs(t, "ann") : await unrecorded(t);
      const { threadId, userMessage } = await t.run(async (ctx) => {
        const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Quote", createdAt: 1, updatedAt: 1 });
        const userMessage = await ctx.db.insert("messages", {
          threadId,
          userId: "ann",
          role: "user",
          content: "price this",
          createdAt: 2,
          updatedAt: 2,
          attachments: [attachment(storageId)],
        });
        await ctx.db.insert("messages", {
          threadId,
          userId: "ann",
          role: "assistant",
          content: "done",
          status: "complete",
          createdAt: 3,
          updatedAt: 3,
        });
        return { threadId, userMessage };
      });
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * DAY);
      const ann = t.withIdentity(as("ann"));
      await ann.mutation(api.messages.updateUserMessage, { threadId, messageId: userMessage, content: "edited" });
      await ann.mutation(api.messages.prepareAssistantRetryFromUser, { threadId, userMessageId: userMessage });
      const branch = await ann.mutation(api.threads.branchThread, { threadId, messageId: userMessage });
      expect(branch).toBeTruthy();
    },
  );
});

describe("attached only when something keeps the file", () => {
  const later = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + UPLOAD_CLAIM_WINDOW_MS + 60_000);
  const sweep = (t: T) => t.mutation(internal.uploads.ownership.sweepOrphans, {});
  const attachedAt = async (t: T, storageId: Id<"_storage">) =>
    (await uploadRows(t)).find((row) => row.storageId === storageId)?.attachedAt;

  /** Ann's chat with a reply still being written, so enqueue waits. */
  async function busyThread(t: T) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Busy", createdAt: 1, updatedAt: 1 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId, assistantId };
    });
  }

  async function enqueue(t: T, threadId: Id<"threads">, storageId: Id<"_storage">) {
    return await t.withIdentity(as("ann")).mutation(api.messageQueue.enqueue, {
      threadId,
      content: "queued",
      attachments: [attachment(storageId)],
    });
  }

  test("queue cancel: the file was never kept, so the sweep reclaims it", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId } = await busyThread(t);
    const { queuedId, sentNow } = await enqueue(t, threadId, storageId);
    expect(sentNow).toBe(false);
    expect(await attachedAt(t, storageId)).toBeUndefined();
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId });
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(false);
  });

  test("queue send: drain marks the file attached in the write that sends it, and the sweep keeps it", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId, assistantId } = await busyThread(t);
    await enqueue(t, threadId, storageId);
    await t.run(async (ctx) => ctx.db.patch(assistantId, { status: "complete" }));
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    expect(await attachedAt(t, storageId)).toEqual(expect.any(Number));
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
  });

  test("queue send right away on an idle chat marks it attached", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const threadId = await t.run(async (ctx) =>
      ctx.db.insert("threads", { userId: "ann", title: "Idle", createdAt: 1, updatedAt: 1 }),
    );
    expect((await enqueue(t, threadId, storageId)).sentNow).toBe(true);
    expect(await attachedAt(t, storageId)).toEqual(expect.any(Number));
  });

  test("queue failure: a queued row dropped because its chat is gone keeps nothing", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId } = await busyThread(t);
    await enqueue(t, threadId, storageId);
    await t.run(async (ctx) => ctx.db.delete(threadId));
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(false);
    expect(await t.run(async (ctx) => ctx.db.query("queuedMessages").collect())).toHaveLength(0);
    expect(await attachedAt(t, storageId)).toBeUndefined();
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(false);
  });

  test("a file already sent stays kept when a later queued copy is cancelled", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId } = await busyThread(t);
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "first",
      attachments: [attachment(storageId)],
    });
    const { queuedId } = await enqueue(t, threadId, storageId);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId });
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
  });

  async function paintedImage(t: T) {
    const storageId = await unrecorded(t);
    await t.mutation(internal.uploads.ownership.registerServerFilesInternal, { userId: "ann", storageIds: [storageId] });
    const assistantId = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Art", createdAt: 1, updatedAt: 1 });
      return await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        streamId: "stream_now",
        phases: [{ kind: "image", pending: true, prompt: "a van" }],
        createdAt: 2,
        updatedAt: 2,
      });
    });
    return { storageId, assistantId };
  }

  test("a generated image is not kept until it lands; a late paint for a retried reply is swept", async () => {
    const t = setup();
    const { storageId, assistantId } = await paintedImage(t);
    expect(await attachedAt(t, storageId)).toBeUndefined();
    await t.mutation(internal.inference.finalizeLastPendingImage, {
      assistantId,
      prompt: "a van",
      images: ["https://files.test/van.png"],
      ok: true,
      expectedStreamId: "stream_before_retry",
      storageIds: [storageId],
      ownerUserId: "ann",
    });
    expect(await attachedAt(t, storageId)).toBeUndefined();
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(false);
  });

  test("a generated image that lands on its message is kept in the same write", async () => {
    const t = setup();
    const { storageId, assistantId } = await paintedImage(t);
    await t.mutation(internal.inference.finalizeLastPendingImage, {
      assistantId,
      prompt: "a van",
      images: ["https://files.test/van.png"],
      ok: true,
      expectedStreamId: "stream_now",
      storageIds: [storageId],
      ownerUserId: "ann",
    });
    const message = await t.run(async (ctx) => ctx.db.get(assistantId));
    expect(message?.phases?.[0]).toEqual(expect.objectContaining({ images: ["https://files.test/van.png"] }));
    expect(await attachedAt(t, storageId)).toEqual(expect.any(Number));
    later();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
  });

  test("a paint for a deleted reply keeps nothing", async () => {
    const t = setup();
    const { storageId, assistantId } = await paintedImage(t);
    await t.run(async (ctx) => ctx.db.delete(assistantId));
    await t.mutation(internal.inference.finalizeLastPendingImage, {
      assistantId,
      prompt: "a van",
      images: ["https://files.test/van.png"],
      ok: true,
      storageIds: [storageId],
      ownerUserId: "ann",
    });
    expect(await attachedAt(t, storageId)).toBeUndefined();
  });
});

describe("queued files are held against the sweep", () => {
  const sweep = (t: T) => t.mutation(internal.uploads.ownership.sweepOrphans, {});
  const rowFor = async (t: T, storageId: Id<"_storage">) =>
    (await uploadRows(t)).find((row) => row.storageId === storageId);

  async function busyThread(t: T) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Busy", createdAt: 1, updatedAt: 1 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId, assistantId };
    });
  }

  /** Upload, then enqueue one minute before the claim window closes. */
  async function enqueueNearExpiry(t: T) {
    const start = Date.now();
    const storageId = await uploadAs(t, "ann");
    const { threadId, assistantId } = await busyThread(t);
    vi.spyOn(Date, "now").mockReturnValue(start + UPLOAD_CLAIM_WINDOW_MS - 60_000);
    const { queuedId, sentNow } = await t.withIdentity(as("ann")).mutation(api.messageQueue.enqueue, {
      threadId,
      content: "queued at 23h59m",
      attachments: [attachment(storageId)],
    });
    expect(sentNow).toBe(false);
    expect((await rowFor(t, storageId))?.queuedHolds).toBe(1);
    // An hour past the window: without the hold, the sweep would take it.
    vi.spyOn(Date, "now").mockReturnValue(start + UPLOAD_CLAIM_WINDOW_MS + 60 * 60 * 1000);
    return { storageId, threadId, assistantId, queuedId };
  }

  test("enqueue near expiry, sweep, then drain still sends the file", async () => {
    const t = setup();
    const { storageId, threadId, assistantId } = await enqueueNearExpiry(t);
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
    await t.run(async (ctx) => ctx.db.patch(assistantId, { status: "complete" }));
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const sent = (await userMessages(t, "ann")).find((m) => m.content === "queued at 23h59m");
    expect(sent?.attachments?.[0]?.storageId).toBe(storageId);
    const row = await rowFor(t, storageId);
    expect(row?.attachedAt).toEqual(expect.any(Number));
    expect(row?.queuedHolds).toBeUndefined();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
  });

  test("cancel releases the hold, and the sweep then reclaims the file", async () => {
    const t = setup();
    const { storageId, queuedId } = await enqueueNearExpiry(t);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId });
    expect((await rowFor(t, storageId))?.queuedHolds).toBeUndefined();
    await sweep(t);
    expect(await exists(t, storageId)).toBe(false);
  });

  test("two queued turns naming one file: the file is held until both are gone", async () => {
    const t = setup();
    const start = Date.now();
    const storageId = await uploadAs(t, "ann");
    const { threadId } = await busyThread(t);
    const ann = t.withIdentity(as("ann"));
    const ids = [];
    for (const content of ["one", "two"]) {
      ids.push((await ann.mutation(api.messageQueue.enqueue, { threadId, content, attachments: [attachment(storageId)] })).queuedId);
    }
    expect((await rowFor(t, storageId))?.queuedHolds).toBe(2);
    vi.spyOn(Date, "now").mockReturnValue(start + UPLOAD_CLAIM_WINDOW_MS + 60 * 60 * 1000);
    await ann.mutation(api.messageQueue.remove, { queuedId: ids[0]! });
    expect((await rowFor(t, storageId))?.queuedHolds).toBe(1);
    await sweep(t);
    expect(await exists(t, storageId)).toBe(true);
    await ann.mutation(api.messageQueue.remove, { queuedId: ids[1]! });
    await sweep(t);
    expect(await exists(t, storageId)).toBe(false);
  });

  test("deleting the chat drops its queue and releases the holds", async () => {
    const t = setup();
    const { storageId, threadId } = await enqueueNearExpiry(t);
    await t.run(async (ctx) => {
      const { deleteQueuedForThread } = await import("../messageQueue");
      await deleteQueuedForThread(ctx, threadId);
    });
    expect((await rowFor(t, storageId))?.queuedHolds).toBeUndefined();
  });

  test("a queued file whose bytes vanished fails the turn with the friendly text, then the next one sends", async () => {
    const t = setup();
    const { storageId, threadId, assistantId } = await enqueueNearExpiry(t);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.enqueue, { threadId, content: "plain follow-up" });
    await t.run(async (ctx) => {
      await ctx.storage.delete(storageId);
      await ctx.db.patch(assistantId, { status: "complete" });
    });
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const messages = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.threadId === threadId),
    );
    const failedUser = messages.find((m) => m.content === "queued at 23h59m");
    expect(failedUser?.attachments?.[0]).toEqual(
      expect.objectContaining({ name: "quote.pdf", skippedReason: "That file isn't available. Attach it again." }),
    );
    expect(failedUser?.attachments?.[0]?.storageId).toBeUndefined();
    const failedReply = messages.find((m) => m.role === "assistant" && m.createdAt === (failedUser?.createdAt ?? 0) + 1);
    expect(failedReply).toEqual(
      expect.objectContaining({ status: "error", content: "That file isn't available. Attach it again." }),
    );
    expect(failedReply?.streamId).toBeUndefined();
    // The plain follow-up went out as a normal turn.
    expect(messages.some((m) => m.role === "user" && m.content === "plain follow-up")).toBe(true);
    expect(await t.run(async (ctx) => ctx.db.query("queuedMessages").collect())).toHaveLength(0);
  });

  test("a pre-ship queued file (no upload row) still sends, untouched by holds", async () => {
    const t = setup();
    const legacy = await unrecorded(t);
    const { threadId, assistantId } = await busyThread(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("queuedMessages", {
        threadId,
        userId: "ann",
        content: "queued before deploy",
        attachments: [attachment(legacy)],
        createdAt: 3,
      });
      await ctx.db.patch(assistantId, { status: "complete" });
    });
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const sent = (await userMessages(t, "ann")).find((m) => m.content === "queued before deploy");
    expect(sent?.attachments?.[0]?.storageId).toBe(legacy);
    expect(await uploadRows(t)).toHaveLength(0);
  });
});

/** False only in the prepared rollback build, where a lock, purge or
 *  released hold never deletes bytes (uploads/ownership.ts). */
const DELETES = REFERENCE_DELETES_IN_THIS_BUILD;

describe("a lock or incognito purge keeps a file another chat still shows", () => {
  // Sends schedule a reply turn; held so it can't rewrite a message between
  // reading the chat and locking it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  const LOCK = {
    version: 1,
    salt: "salt",
    iterations: 1,
    passwordWrapped: "iv.wrapped",
    recoveryWrapped: "iv.recovery",
  };

  /** Locks a chat the way the client does: every message re-sealed. */
  async function lock(t: T, threadId: Id<"threads">) {
    const messages = await messagesIn(t, threadId);
    await t.withIdentity(as("ann")).mutation(api.lockedThreads.lockThread, {
      threadId,
      lock: LOCK,
      lockedTitle: "sealed",
      bodies: messages.map((m) => ({ messageId: m._id, content: `sealed ${m.content}`, updatedAt: m.updatedAt })),
    });
  }

  /** Ann sends `storageId` in a new chat (incognito if asked); the reply is settled. */
  async function send(t: T, storageId: Id<"_storage">, incognito = false) {
    const sent = await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "price this",
      attachments: [attachment(storageId)],
      ...(incognito ? { incognito: true } : {}),
    });
    await t.run(async (ctx) => ctx.db.patch(sent.assistantId, { status: "complete", content: "done" }));
    return sent;
  }

  /** The attachment ids a chat's messages still carry, as the chat renders them. */
  async function shown(t: T, threadId: Id<"threads">) {
    const messages = await messagesIn(t, threadId);
    return messages.flatMap((m) => (m.attachments ?? []).map((a) => a.storageId));
  }

  async function messagesIn(t: T, threadId: Id<"threads">) {
    return await t.run(async (ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect(),
    );
  }

  const png = () => new TextEncoder().encode("png bytes").buffer as ArrayBuffer;

  /** A finished reply in a new chat of Ann's: an image phase, legacy (URLs
   *  only) unless `storageIds` is given via finalizeLastPendingImage. */
  async function paintedReply(t: T, storageId?: Id<"_storage">) {
    const { threadId, assistantId } = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Art", createdAt: 1, updatedAt: 1 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "complete",
        phases: storageId
          ? [{ kind: "image" as const, pending: true, prompt: "a van" }]
          : [{ kind: "image" as const, prompt: "a van", images: ["https://files.test/old.png"], ok: true }],
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId, assistantId };
    });
    if (storageId) {
      await t.mutation(internal.inference.finalizeLastPendingImage, {
        assistantId,
        prompt: "a van",
        images: ["https://files.test/van.png"],
        ok: true,
        storageIds: [storageId],
        ownerUserId: "ann",
      });
    }
    return { threadId, assistantId };
  }

  const rowOf = async (t: T, storageId: Id<"_storage">) =>
    (await uploadRows(t)).find((row) => row.storageId === storageId);

  /** Ann's file recorded before chats and branding were tracked: a row
   *  with no threadIds and no branding flag. */
  async function recordedLegacy(t: T, type = "application/pdf") {
    await seats(t);
    return await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["old bytes"], { type }));
      await ctx.db.insert("uploads", { storageId, userId: "ann", claimedAt: 1, attachedAt: 1 });
      return storageId;
    });
  }

  /** A chat seeded the old way, with `storageId` on its first message. */
  async function seededChat(t: T, storageId: Id<"_storage">) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Quote", createdAt: 1, updatedAt: 1 });
      const messageId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content: "price this",
        createdAt: 2,
        updatedAt: 2,
        attachments: [attachment(storageId)],
      });
      return { threadId, messageId };
    });
  }

  /** A chat of Ann's whose reply is still being written, so a send queues. */
  async function busyChat(t: T) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Queue", createdAt: 3, updatedAt: 3 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: 4,
        updatedAt: 4,
      });
      return { assistantId, threadId };
    });
  }

  async function enqueue(t: T, threadId: Id<"threads">, storageId: Id<"_storage">) {
    const queued = await t
      .withIdentity(as("ann"))
      .mutation(api.messageQueue.enqueue, { threadId, content: "Next", attachments: [attachment(storageId)] });
    expect(queued.sentNow).toBe(false);
    return queued;
  }

  /** The busy chat's reply settles and its queue drains. */
  async function settleAndDrain(t: T, busy: { assistantId: Id<"messages">; threadId: Id<"threads"> }) {
    await t.run(async (ctx) => ctx.db.patch(busy.assistantId, { status: "complete" }));
    await t.mutation(internal.messageQueue.drain, { threadId: busy.threadId });
  }

  // Release owner's repro fixtures for e80e2f8 (all failed there).
  test("a file from before chats were tracked, re-sent into an unrelated chat, survives locking the first", async () => {
    const t = setup();
    const id = await recordedLegacy(t);
    const a = await seededChat(t, id);
    const b = await send(t, id);
    expect((await rowOf(t, id))?.threadIds).toBeUndefined();
    await lock(t, a.threadId);
    expect(await shown(t, b.threadId)).toEqual([id]);
    expect(await exists(t, id)).toBe(true);
  });

  test("a file from before chats were tracked survives purging an incognito chat it was re-sent in", async () => {
    const t = setup();
    const id = await recordedLegacy(t);
    const a = await seededChat(t, id);
    const b = await send(t, id, true);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: b.threadId });
    expect(await shown(t, a.threadId)).toEqual([id]);
    expect(await exists(t, id)).toBe(true);
  });

  test("a queued send survives locking the only chat that showed the file, then sends it", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const a = await send(t, id);
    const busy = await busyChat(t);
    await enqueue(t, busy.threadId, id);
    expect((await rowOf(t, id))?.queuedHolds).toBe(1);
    await lock(t, a.threadId);
    expect(await exists(t, id)).toBe(true);
    await settleAndDrain(t, busy);
    expect(await shown(t, busy.threadId)).toEqual([id]);
    expect(await rowOf(t, id)).toEqual(expect.objectContaining({ threadIds: [busy.threadId] }));
    expect((await rowOf(t, id))?.queuedHolds).toBeUndefined();
  });

  test("a branch keeps a file through locking its source and purging a separate incognito copy", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const a = await send(t, id);
    const b = await send(t, id, true);
    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId: a.threadId, messageId: a.userMessageId });
    await lock(t, a.threadId);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: b.threadId });
    expect(await shown(t, branch.threadId)).toEqual([id]);
    expect(await exists(t, id)).toBe(true);
  });

  test("an image shown only in a phase survives a queued re-send and locking its chat", async () => {
    const t = setup();
    await seats(t);
    const id = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const a = await paintedReply(t, id);
    const busy = await busyChat(t);
    await enqueue(t, busy.threadId, id);
    await lock(t, a.threadId);
    expect(await exists(t, id)).toBe(true);
    await settleAndDrain(t, busy);
    expect(await shown(t, busy.threadId)).toEqual([id]);
  });

  test("a queued turn from before this build (no hold) keeps a file from before tracking", async () => {
    const t = setup();
    const id = await recordedLegacy(t);
    const a = await seededChat(t, id);
    const busy = await busyChat(t);
    await enqueue(t, busy.threadId, id);
    const row = await rowOf(t, id);
    await t.run(async (ctx) => ctx.db.patch(row!._id, { queuedHolds: undefined, threadIds: undefined }));
    await lock(t, a.threadId);
    expect(await exists(t, id)).toBe(true);
    await settleAndDrain(t, busy);
    expect(await shown(t, busy.threadId)).toEqual([id]);
  });

  test("an image phase with URLs and an empty storage id list still may show any image", async () => {
    const t = setup();
    await seats(t);
    const id = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const a = await paintedReply(t, id);
    const b = await send(t, id);
    await t.run(async (ctx) =>
      ctx.db.patch(a.assistantId, {
        phases: [{ kind: "image", images: ["https://files.test/van.png"], storageIds: [], ok: true }],
      }),
    );
    await lock(t, b.threadId);
    expect(await exists(t, id)).toBe(true);
  });

  test("two queued turns hold a file twice: it survives the lock, one cancel and one send", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const a = await send(t, id);
    const first = await busyChat(t);
    const second = await busyChat(t);
    const cancelled = await enqueue(t, first.threadId, id);
    await enqueue(t, second.threadId, id);
    expect((await rowOf(t, id))?.queuedHolds).toBe(2);
    await lock(t, a.threadId);
    expect(await exists(t, id)).toBe(true);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId: cancelled.queuedId });
    expect((await rowOf(t, id))?.queuedHolds).toBe(1);
    await settleAndDrain(t, second);
    expect((await rowOf(t, id))?.queuedHolds).toBeUndefined();
    expect(await shown(t, second.threadId)).toEqual([id]);
    // The chat that sent it is now the only one showing it.
    for (const m of await messagesIn(t, second.threadId)) {
      await t.run(async (ctx) => ctx.db.patch(m._id, { status: "complete" }));
    }
    await lock(t, second.threadId);
    expect(await exists(t, id)).toBe(!DELETES);
  });

  test("purging an incognito chat drops its own queued copy first, so the file goes with it", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const b = await send(t, id, true);
    await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        threadId: b.threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: Date.now() + 1,
        updatedAt: Date.now() + 1,
      }),
    );
    await enqueue(t, b.threadId, id);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: b.threadId });
    expect(await exists(t, id)).toBe(!DELETES);
    expect(Boolean(await rowOf(t, id))).toBe(!DELETES);
  });

  /** Runs the sweep three claim windows from now. */
  async function sweepLater(t: T) {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * UPLOAD_CLAIM_WINDOW_MS);
    try {
      await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    } finally {
      clock.mockRestore();
    }
  }

  // Release owner's redeploy fixtures for 3191797: a queued turn written by
  // code that held only never-attached files (a rollback, then this build).
  test.each(["lock", "purge"])(
    "%s keeps a tracked file an older queued turn names without a hold",
    async (operation) => {
      const t = setup();
      const id = await uploadAs(t, "ann");
      const source = await send(t, id, operation === "purge");
      const pending = await busyChat(t);
      await enqueue(t, pending.threadId, id);
      const row = (await rowOf(t, id))!;
      expect(row.threadIds).toContain(source.threadId);
      await t.run(async (ctx) => ctx.db.patch(row._id, { queuedHolds: undefined }));
      if (operation === "lock") await lock(t, source.threadId);
      else await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: source.threadId });
      await sweepLater(t);
      expect(await exists(t, id)).toBe(true);
      await settleAndDrain(t, pending);
      expect(await shown(t, pending.threadId)).toEqual([id]);
    },
  );

  test.each(["none", "other chat", "queued", "old queued", "branding"])(
    "cancelling the last hold after the last chat was locked: deleted unless something still uses it (%s)",
    async (keep) => {
      const t = setup();
      const id = await uploadAs(t, "ann");
      const source = await send(t, id);
      const pending = await busyChat(t);
      const ann = t.withIdentity(as("ann"));
      const cancelled = await enqueue(t, pending.threadId, id);
      const last = await busyChat(t);
      if (keep === "other chat") await send(t, id);
      if (keep === "branding") await ann.mutation(api.skills.create, skillArgs(id));
      if (keep === "queued" || keep === "old queued") await enqueue(t, last.threadId, id);
      if (keep === "old queued") {
        // Two queued turns, one of them from older code that held nothing.
        const row = (await rowOf(t, id))!;
        await t.run(async (ctx) => ctx.db.patch(row._id, { queuedHolds: 1 }));
      }
      await lock(t, source.threadId);
      expect(await exists(t, id)).toBe(true);
      await ann.mutation(api.messageQueue.remove, { queuedId: cancelled.queuedId });
      await sweepLater(t);
      expect(await exists(t, id)).toBe(keep !== "none" || !DELETES);
      if (keep === "queued" || keep === "old queued") {
        await settleAndDrain(t, last);
        expect(await shown(t, last.threadId)).toEqual([id]);
      }
    },
  );

  test("the last queued send drains without its file being freed, and the sweep keeps it", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const source = await send(t, id);
    const pending = await busyChat(t);
    await enqueue(t, pending.threadId, id);
    await lock(t, source.threadId);
    await settleAndDrain(t, pending);
    await sweepLater(t);
    expect(await exists(t, id)).toBe(true);
    expect(await shown(t, pending.threadId)).toEqual([id]);
  });

  test("a dropped queued turn (its chat locked) frees a file no chat shows", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const source = await send(t, id);
    const pending = await busyChat(t);
    await enqueue(t, pending.threadId, id);
    await lock(t, source.threadId);
    // The queue's own chat is locked before it drains: the turn is dropped.
    await t.run(async (ctx) => ctx.db.patch(pending.threadId, { lock: LOCK, lockedTitle: "sealed" }));
    await settleAndDrain(t, pending);
    expect(await exists(t, id)).toBe(!DELETES);
    expect(Boolean(await rowOf(t, id))).toBe(!DELETES);
  });

  test("more queued turns than the bound: a file with no hold is kept", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const source = await send(t, id);
    await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Queue", createdAt: 3, updatedAt: 3 });
      for (let i = 0; i <= QUEUE_SCAN_MAX_ROWS; i += 1) {
        await ctx.db.insert("queuedMessages", { threadId, userId: "ann", content: `q${i}`, createdAt: 10 + i });
      }
    });
    await lock(t, source.threadId);
    expect(await exists(t, id)).toBe(true);
  });

  test("after a rollback, untrackAfterRollback makes every row legacy, and a lock then keeps the file", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const source = await send(t, id);
    // Older code sent it into another chat without recording that chat.
    const other = await seededChat(t, id);
    const old = await recordedLegacy(t);
    expect(await t.query(internal.uploads.migrate.trackingHealth, {})).toEqual(
      expect.objectContaining({ tracked: 1, legacy: 1, isDone: true }),
    );
    expect(await t.mutation(internal.uploads.migrate.untrackAfterRollback, {})).toEqual(
      expect.objectContaining({ untracked: 1, done: true }),
    );
    expect(await t.query(internal.uploads.migrate.trackingHealth, {})).toEqual(
      expect.objectContaining({ tracked: 0, legacy: 2, isDone: true }),
    );
    expect((await rowOf(t, id))?.threadIds).toBeUndefined();
    await lock(t, source.threadId);
    expect(await shown(t, other.threadId)).toEqual([id]);
    expect(await exists(t, id)).toBe(true);
    expect(await exists(t, old)).toBe(true);
    // Sending it again doesn't start tracking it.
    await send(t, id);
    expect((await rowOf(t, id))?.threadIds).toBeUndefined();
  });

  test("a cancelled turn that held nothing (queued by older code) frees a tracked file nothing uses, and keeps a legacy one", async () => {
    const t = setup();
    const tracked = await uploadAs(t, "ann");
    const legacy = await recordedLegacy(t);
    const source = await send(t, tracked);
    const legacyChat = await seededChat(t, legacy);
    const pending = await busyChat(t);
    const forTracked = await enqueue(t, pending.threadId, tracked);
    const forLegacy = await enqueue(t, pending.threadId, legacy);
    await t.run(async (ctx) => {
      for (const id of [tracked, legacy]) {
        const row = (await ctx.db.query("uploads").collect()).find((r) => r.storageId === id)!;
        await ctx.db.patch(row._id, { queuedHolds: undefined });
      }
    });
    await lock(t, source.threadId);
    await lock(t, legacyChat.threadId);
    expect(await exists(t, tracked)).toBe(true);
    const ann = t.withIdentity(as("ann"));
    await ann.mutation(api.messageQueue.remove, { queuedId: forTracked.queuedId });
    await ann.mutation(api.messageQueue.remove, { queuedId: forLegacy.queuedId });
    expect(await exists(t, tracked)).toBe(!DELETES);
    expect(Boolean(await rowOf(t, tracked))).toBe(!DELETES);
    expect(await exists(t, legacy)).toBe(true);
  });

  test.each(["lock", "purge", "last cancel"])(
    "with FES_UPLOAD_REFERENCE_DELETES off, %s keeps the bytes and still drops the chat",
    async (action) => {
      vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "off");
      const t = setup();
      const id = await uploadAs(t, "ann");
      const a = await send(t, id, action === "purge");
      const ann = t.withIdentity(as("ann"));
      const queued = action === "last cancel" ? await enqueue(t, (await busyChat(t)).threadId, id) : null;
      if (action === "purge") await ann.mutation(api.threads.purgeIncognito, { threadId: a.threadId });
      else await lock(t, a.threadId);
      expect((await rowOf(t, id))?.threadIds).toEqual([]);
      if (queued) await ann.mutation(api.messageQueue.remove, { queuedId: queued.queuedId });
      await sweepLater(t);
      expect(await exists(t, id)).toBe(true);
      // Switched back on, reference deletes run again (in a build that has them).
      vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "");
      expect(referenceDeletesEnabled()).toBe(DELETES);
    },
  );

  test("the switch is read on each call: off then on", async () => {
    vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", " OFF ");
    expect(referenceDeletesEnabled()).toBe(false);
    vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "on");
    expect(referenceDeletesEnabled()).toBe(DELETES);
  });

  test("this build's reference-delete setting (false only in the prepared rollback build)", async () => {
    expect(REFERENCE_DELETES_IN_THIS_BUILD).toBe(true);
  });

  test.skipIf(DELETES)("the prepared rollback build keeps bytes on lock, purge and last cancel with the env unset", async () => {
    expect(referenceDeletesEnabled()).toBe(false);
    const t = setup();
    const locked = await uploadAs(t, "ann");
    const purged = await uploadAs(t, "ann");
    const cancelled = await uploadAs(t, "ann");
    const a = await send(t, locked);
    const b = await send(t, purged, true);
    const c = await send(t, cancelled);
    const queued = await enqueue(t, (await busyChat(t)).threadId, cancelled);
    await lock(t, a.threadId);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: b.threadId });
    await lock(t, c.threadId);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId: queued.queuedId });
    await sweepLater(t);
    for (const id of [locked, purged, cancelled]) {
      expect(await exists(t, id)).toBe(true);
      // Tracking is kept: the locked or purged chat is dropped, nothing else lost.
      expect((await rowOf(t, id))?.threadIds).toEqual([]);
    }
  });

  // Release owner's window fixtures for c37a7b7: a second chat written by
  // 18f0460-style code (a message carrying the file, no tracking) next to
  // this build. Before the reconcile the switch is off (the runbook); after
  // untrackAfterRollback it may be on again.
  describe.each(["old writer, switch off", "tracked writer", "old writer, after reconcile"])("%s", (state) => {
    test.each(["lock", "purge", "last cancel"])("%s keeps the live copy in the other chat", async (action) => {
      const t = setup();
      const id = await uploadAs(t, "ann");
      const a = await send(t, id, action === "purge");
      const ann = t.withIdentity(as("ann"));
      const b = state === "tracked writer" ? await send(t, id) : await seededChat(t, id);
      expect(await shown(t, b.threadId)).toEqual([id]);
      expect((await rowOf(t, id))?.threadIds).toEqual(state === "tracked writer" ? [a.threadId, b.threadId] : [a.threadId]);
      const queued = action === "last cancel" ? await enqueue(t, (await busyChat(t)).threadId, id) : null;
      if (state === "old writer, switch off") vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "off");
      if (state === "old writer, after reconcile") {
        await t.mutation(internal.uploads.migrate.untrackAfterRollback, {});
      }
      if (action === "purge") await ann.mutation(api.threads.purgeIncognito, { threadId: a.threadId });
      else await lock(t, a.threadId);
      if (queued) {
        expect(await exists(t, id)).toBe(true);
        await ann.mutation(api.messageQueue.remove, { queuedId: queued.queuedId });
      }
      await sweepLater(t);
      expect(await shown(t, b.threadId)).toEqual([id]);
      expect(await exists(t, id)).toBe(true);
    });
  });

  test("an unheld queued turn's cancel reclaims a tracked file after its last chat was locked", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    const a = await send(t, id);
    const queued = await enqueue(t, (await busyChat(t)).threadId, id);
    const row = (await rowOf(t, id))!;
    await t.run(async (ctx) => ctx.db.patch(row._id, { queuedHolds: undefined }));
    await lock(t, a.threadId);
    expect(await exists(t, id)).toBe(true);
    await t.withIdentity(as("ann")).mutation(api.messageQueue.remove, { queuedId: queued.queuedId });
    await sweepLater(t);
    expect(await exists(t, id)).toBe(!DELETES);
  });

  test("the orphan sweep never takes an attached, held or chat-tracked file, switch or not", async () => {
    vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "off");
    const t = setup();
    const [attached, held, tracked, orphan] = [
      await uploadAs(t, "ann"),
      await uploadAs(t, "ann"),
      await uploadAs(t, "ann"),
      await uploadAs(t, "ann"),
    ];
    const chat = await send(t, attached);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("uploads").collect();
      const of = (id: Id<"_storage">) => rows.find((r) => r.storageId === id)!;
      await ctx.db.patch(of(held)._id, { queuedHolds: 1 });
      // Shown in a chat but not marked attached (should never happen).
      await ctx.db.patch(of(tracked)._id, { threadIds: [chat.threadId] });
    });
    await sweepLater(t);
    expect(await exists(t, attached)).toBe(true);
    expect(await exists(t, held)).toBe(true);
    expect(await exists(t, tracked)).toBe(true);
    expect((await rowOf(t, tracked))?.attachedAt).toBeDefined();
    // Ordinary orphan cleanup is not gated by the switch.
    expect(await exists(t, orphan)).toBe(false);
  });

  test.each(["chat", "held", "unheld queued", "legacy attached", "switch off"])(
    "replacing or removing a logo keeps a file something else may use (%s), flag and all",
    async (kind) => {
      const t = setup();
      await seats(t);
      const ann = t.withIdentity(as("ann"));
      const id = kind === "legacy attached" ? await recordedLegacy(t, "image/png") : await uploadAs(t, "ann");
      if (kind === "chat") await send(t, id);
      const { id: skillId } = (await ann.mutation(api.skills.create, skillArgs(id))) as { id: Id<"skills"> };
      expect((await rowOf(t, id))?.branding).toBe(true);
      if (kind === "held" || kind === "unheld queued") {
        await enqueue(t, (await busyChat(t)).threadId, id);
        if (kind === "unheld queued") {
          const row = (await rowOf(t, id))!;
          await t.run(async (ctx) => ctx.db.patch(row._id, { queuedHolds: undefined }));
        }
      }
      if (kind === "switch off") vi.stubEnv("FES_UPLOAD_REFERENCE_DELETES", "off");
      await ann.mutation(api.skills.update, { id: skillId, ...skillArgs(await uploadAs(t, "ann", "branding")) });
      expect(await exists(t, id)).toBe(true);
      expect((await rowOf(t, id))?.branding).toBe(true);
      // Removing the skill (now on the replacement) still leaves this file alone.
      await ann.mutation(api.skills.remove, { id: skillId });
      expect(await exists(t, id)).toBe(true);
    },
  );

  test("a replaced, cleared or removed logo is never deleted, even when nothing else uses it", async () => {
    const t = setup();
    const ann = t.withIdentity(as("ann"));
    const logo = await uploadAs(t, "ann", "branding");
    const banner = await uploadAs(t, "ann", "branding");
    const { id: skillId } = (await ann.mutation(api.skills.create, skillArgs(logo, banner))) as { id: Id<"skills"> };
    const next = await uploadAs(t, "ann", "branding");
    await ann.mutation(api.skills.update, { id: skillId, ...skillArgs(next), clearBanner: true });
    await ann.mutation(api.skills.remove, { id: skillId });
    await sweepLater(t);
    for (const id of [logo, banner, next]) {
      expect(await exists(t, id)).toBe(true);
      expect((await rowOf(t, id))?.branding).toBe(true);
    }
  });

  test.each(["attached", "held", "in a chat", "logo"])(
    "transcription cleanup keeps a file of the caller's that is %s; a fresh clip is deleted",
    async (kind) => {
      const t = setup();
      const ann = t.withIdentity(as("ann"));
      const id = await uploadAs(t, "ann");
      const chat = await busyChat(t);
      await t.run(async (ctx) => {
        const row = (await ctx.db.query("uploads").collect()).find((r) => r.storageId === id)!;
        const patch =
          kind === "attached"
            ? { attachedAt: 1 }
            : kind === "held"
              ? { queuedHolds: 1 }
              : kind === "in a chat"
                ? { threadIds: [chat.threadId] }
                : { branding: true };
        await ctx.db.patch(row._id, patch);
      });
      expect(await ann.mutation(internal.uploads.ownership.deleteOwnedFile, { storageId: id })).toBe(false);
      expect(await exists(t, id)).toBe(true);
      const clip = await uploadAs(t, "ann");
      expect(await ann.mutation(internal.uploads.ownership.deleteOwnedFile, { storageId: clip })).toBe(true);
      expect(await exists(t, clip)).toBe(false);
    },
  );

  test("repair keeps a row that lists a chat, overflowed or is a logo but was never marked attached; the sweep leaves it", async () => {
    const t = setup();
    const chat = await busyChat(t);
    const listed = await uploadAs(t, "ann");
    const overflowed = await uploadAs(t, "ann");
    const logo = await uploadAs(t, "ann");
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("uploads").collect();
      const of = (id: Id<"_storage">) => rows.find((r) => r.storageId === id)!._id;
      await ctx.db.patch(of(listed), { threadIds: [chat.threadId] });
      await ctx.db.patch(of(overflowed), { threadsOverflow: true });
      await ctx.db.patch(of(logo), { branding: true });
    });
    await t.mutation(internal.uploads.migrate.untrackAfterRollback, {});
    await sweepLater(t);
    for (const id of [listed, overflowed, logo]) {
      expect(await exists(t, id)).toBe(true);
      expect(await rowOf(t, id)).toEqual(expect.objectContaining({ attachedAt: expect.any(Number) }));
      expect((await rowOf(t, id))?.threadIds).toBeUndefined();
    }
  });

  test("the sweep never takes a logo or banner, even one never marked attached", async () => {
    const t = setup();
    const logo = await uploadAs(t, "ann");
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("uploads").collect()).find((r) => r.storageId === logo)!;
      await ctx.db.patch(row._id, { branding: true, threadIds: undefined });
    });
    await sweepLater(t);
    expect(await exists(t, logo)).toBe(true);
  });

  test("a repair started right after a row was written still covers it", async () => {
    const t = setup();
    const id = await uploadAs(t, "ann");
    await t.mutation(internal.uploads.migrate.untrackAfterRollback, {});
    expect((await rowOf(t, id))?.threadIds).toBeUndefined();
  });

  test("untrackAfterRollback fixes its cutoff at the start and leaves rows written after it", async () => {
    const t = setup();
    const before = await uploadAs(t, "ann");
    const after = await uploadAs(t, "ann");
    // Between the two rows: creation times can sit a fraction of a
    // millisecond apart.
    const cutoff = ((await rowOf(t, before))!._creationTime + (await rowOf(t, after))!._creationTime) / 2;
    expect((await rowOf(t, after))!._creationTime).toBeGreaterThan(cutoff);
    expect(await t.mutation(internal.uploads.migrate.untrackAfterRollback, { cutoff })).toEqual({
      untracked: 1,
      done: true,
      cutoff,
    });
    expect((await rowOf(t, before))?.threadIds).toBeUndefined();
    expect((await rowOf(t, after))?.threadIds).toEqual([]);
    expect(await t.query(internal.uploads.migrate.trackingHealth, { before: cutoff })).toEqual(
      expect.objectContaining({ tracked: 0, legacy: 1, isDone: true }),
    );
    expect(await t.query(internal.uploads.migrate.trackingHealth, {})).toEqual(
      expect.objectContaining({ tracked: 1, legacy: 1 }),
    );
  });

  // Release owner's cleanup fixtures for 1341995 and 969f14f: no branding
  // replace, clear or remove, and no transcription cleanup, deletes bytes
  // that a chat, a queued turn or another branding field still uses.
  const OPS = [
    "skills.remove",
    "skills.replace",
    "skills.clear",
    "integrations.remove",
    "integrations.replace",
    "integrations.clear",
    "composio.remove",
    "clip.cleanup",
  ] as const;
  describe.each(["shown", "held", "oldQueue"])("a %s file", (state) => {
    test.each(OPS)("%s keeps its bytes, and the chat or queued turn still has it", async (op) => {
      const t = setup();
      await seats(t);
      const ann = t.withIdentity(as("ann"));
      const file = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
        userId: "ann",
        bytes: png(),
        contentType: "image/png",
      });
      const art = state === "shown" ? await paintedReply(t, file) : null;
      const [kind, action] = op.split(".");
      // Skills and integrations take different args; each pair matches at run time.
      const target = (kind === "skills" ? api.skills : api.integrations) as typeof api.skills;
      const args = (kind === "skills" ? skillArgs : integrationArgs) as (logo: Id<"_storage">, banner?: Id<"_storage">) => ReturnType<typeof skillArgs>;
      const item =
        kind === "clip"
          ? null
          : await ann.mutation(
              target.create,
              action === "clear" ? args(await uploadAs(t, "ann", "branding"), file) : args(file),
            );
      if (state === "oldQueue" && kind === "clip") {
        const sent = await send(t, file);
        await t.run(async (ctx) => ctx.db.delete(sent.threadId));
        const row = (await rowOf(t, file))!;
        await t.run(async (ctx) => ctx.db.patch(row._id, { threadIds: [] }));
      }
      const busy = art ? null : await busyChat(t);
      const queued = busy ? await enqueue(t, busy.threadId, file) : null;
      if (queued) {
        const row = (await rowOf(t, file))!;
        expect(row.queuedHolds).toBe(1);
        if (state === "oldQueue") await t.run(async (ctx) => ctx.db.patch(row._id, { queuedHolds: undefined }));
      }
      if (kind === "clip") {
        await ann.mutation(internal.uploads.ownership.claimForCaller, { storageIds: [file] });
        await ann.mutation(internal.uploads.ownership.deleteOwnedFile, { storageId: file });
      } else if (kind === "composio") {
        await t
          .withIdentity({ ...as("root"), role: "admin" })
          .mutation(internal.composio.removeListing, { id: item!.id as unknown as Id<"integrations"> });
      } else if (action === "remove") {
        await ann.mutation(target.remove, { id: item!.id as never });
      } else if (action === "replace") {
        await ann.mutation(target.update, { id: item!.id as never, ...args(await uploadAs(t, "ann", "branding")) });
      } else {
        const before = (await t.run(async (ctx) => ctx.db.get(item!.id as Id<"skills">)))!;
        await ann.mutation(target.update, { id: item!.id as never, ...args(before.logoId!), clearBanner: true });
      }
      if (art) {
        const phase = (await t.run(async (ctx) => ctx.db.get(art.assistantId)))?.phases?.[0];
        expect(phase).toEqual(expect.objectContaining({ storageIds: [file] }));
      }
      expect(await exists(t, file)).toBe(true);
      expect(await rowOf(t, file)).toBeTruthy();
      await sweepLater(t);
      expect(await exists(t, file)).toBe(true);
      if (busy) {
        await settleAndDrain(t, busy);
        expect(await shown(t, busy.threadId)).toContain(file);
        expect(await exists(t, file)).toBe(true);
      }
    });
  });

  test.each(["clear-same-banner", "swap", "cross-listing", "remove-integration", "remove-composio", "clip-with-logo"])(
    "a file only branding uses keeps its bytes for the field still naming it (%s)",
    async (op) => {
      const t = setup();
      const ann = t.withIdentity(as("ann"));
      const file = await uploadAs(t, "ann", "branding");
      const other = await uploadAs(t, "ann", "branding");
      const skill = (await ann.mutation(
        api.skills.create,
        skillArgs(file, op === "clear-same-banner" ? file : other),
      )) as { id: Id<"skills"> };
      let survivor: Id<"skills"> | Id<"integrations"> = skill.id;
      if (op === "clear-same-banner") {
        await ann.mutation(api.skills.update, { id: skill.id, ...skillArgs(file), clearBanner: true });
      } else if (op === "swap") {
        await ann.mutation(api.skills.update, { id: skill.id, ...skillArgs(other, file) });
      } else if (op === "clip-with-logo") {
        await ann.mutation(internal.uploads.ownership.deleteOwnedFile, { storageId: file });
      } else {
        const { id } = await ann.mutation(api.integrations.create, integrationArgs(file));
        if (op === "cross-listing") {
          await ann.mutation(api.skills.remove, { id: skill.id });
          survivor = id;
        } else if (op === "remove-integration") {
          await ann.mutation(api.integrations.remove, { id });
        } else {
          await t.withIdentity({ ...as("root"), role: "admin" }).mutation(internal.composio.removeListing, { id });
        }
      }
      const live = await t.run(async (ctx) => ctx.db.get(survivor));
      expect(op === "swap" ? live?.bannerId : live?.logoId).toBe(file);
      expect(await exists(t, file)).toBe(true);
      expect(await rowOf(t, file)).toBeTruthy();
      if (op === "swap") expect(await exists(t, other)).toBe(true);
    },
  );

  describe.each(["skills", "integrations"] as const)("%s", (kind) => {
    test.each(["move-banner-to-logo", "move-logo-to-banner", "replace-both"])(
      "%s keeps the bytes of every file the row still names",
      async (op) => {
        const t = setup();
        const ann = t.withIdentity(as("ann"));
        const logo = await uploadAs(t, "ann", "branding");
        const banner = await uploadAs(t, "ann", "branding");
        const replacement = await uploadAs(t, "ann", "branding");
        const target = (kind === "skills" ? api.skills : api.integrations) as typeof api.skills;
        const make = (kind === "skills" ? skillArgs : integrationArgs) as (logo: Id<"_storage">, banner?: Id<"_storage">) => ReturnType<typeof skillArgs>;
        const { id } = (await ann.mutation(target.create, make(logo, banner))) as { id: Id<"skills"> };
        const finalLogo = op === "move-banner-to-logo" ? banner : replacement;
        const finalBanner =
          op === "move-banner-to-logo"
            ? undefined
            : op === "move-logo-to-banner"
              ? logo
              : await uploadAs(t, "ann", "branding");
        await ann.mutation(target.update, { id: id as never, ...make(finalLogo, finalBanner), clearBanner: !finalBanner });
        const row = await t.run(async (ctx) => ctx.db.get(id));
        expect(row?.logoId).toEqual(finalLogo);
        expect(row?.bannerId).toEqual(finalBanner);
        for (const sid of [finalLogo, finalBanner]) {
          if (!sid) continue;
          expect(await exists(t, sid)).toBe(true);
          expect((await rowOf(t, sid))?.branding).toBe(true);
        }
      },
    );
  });

  test("branch shares a file: locking one branch leaves it in the other; locking the last deletes it", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId, userMessageId } = await send(t, storageId);
    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId, messageId: userMessageId });
    expect((await rowOf(t, storageId))?.threadIds).toEqual([threadId, branch.threadId]);

    await lock(t, threadId);
    expect(await shown(t, threadId)).toEqual([]);
    expect(await shown(t, branch.threadId)).toEqual([storageId]);
    expect(await exists(t, storageId)).toBe(true);
    // Only the locked chat's reference was dropped.
    expect((await rowOf(t, storageId))?.threadIds).toEqual([branch.threadId]);

    await lock(t, branch.threadId);
    expect(await exists(t, storageId)).toBe(!DELETES);
    expect(Boolean(await rowOf(t, storageId))).toBe(!DELETES);
  });

  test("the source can be locked too: a branch keeps the file when the chat it came from is locked", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const { threadId, userMessageId } = await send(t, storageId);
    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId, messageId: userMessageId });
    await lock(t, branch.threadId);
    expect(await shown(t, threadId)).toEqual([storageId]);
    expect(await exists(t, storageId)).toBe(true);
  });

  test("a file sent again in an incognito chat survives its purge; one only there is deleted", async () => {
    const t = setup();
    const shared = await uploadAs(t, "ann");
    const kept = await send(t, shared);
    const scratch = await send(t, shared, true);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: scratch.threadId });
    expect(await t.run(async (ctx) => ctx.db.get(scratch.threadId))).toBeNull();
    expect(await exists(t, shared)).toBe(true);
    expect((await rowOf(t, shared))?.threadIds).toEqual([kept.threadId]);

    const alone = await uploadAs(t, "ann");
    const only = await send(t, alone, true);
    await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { threadId: only.threadId });
    expect(await exists(t, alone)).toBe(!DELETES);
    expect(Boolean(await rowOf(t, alone))).toBe(!DELETES);
  });

  test("a chat listed on the row that no longer shows the file doesn't keep it", async () => {
    const t = setup();
    const storageId = await uploadAs(t, "ann");
    const first = await send(t, storageId);
    const second = await send(t, storageId);
    // The second chat is deleted the ordinary way (bytes left alone, row still lists it).
    await t.withIdentity(as("ann")).mutation(api.threads.deleteThread, { threadId: second.threadId });
    expect((await rowOf(t, storageId))?.threadIds).toEqual([first.threadId, second.threadId]);
    await lock(t, first.threadId);
    expect(await exists(t, storageId)).toBe(!DELETES);
  });

  test.each(["recorded before tracking", "unrecorded (pre-ship)"])(
    "a %s file is never deleted by a lock, even when the last branch showing it is locked",
    async (kind) => {
      const t = setup();
      const storageId = await uploadAs(t, "ann");
      const legacy = kind === "unrecorded (pre-ship)" ? await unrecorded(t) : storageId;
      if (kind === "recorded before tracking") {
        await t.run(async (ctx) => {
          const row = (await ctx.db.query("uploads").collect())[0];
          await ctx.db.replace(row._id, { storageId: row.storageId, userId: "ann", claimedAt: row.claimedAt, attachedAt: 1 });
        });
      }
      const { threadId, messageId } = await seededChat(t, legacy);
      const branch = await t.withIdentity(as("ann")).mutation(api.threads.branchThread, { threadId, messageId });
      const grandchild = await t
        .withIdentity(as("ann"))
        .mutation(api.threads.branchThread, { threadId: branch.threadId, messageId: (await shownMessage(t, branch.threadId)) });

      await lock(t, threadId);
      expect(await exists(t, legacy)).toBe(true);
      await lock(t, grandchild.threadId);
      expect(await exists(t, legacy)).toBe(true);
      expect(await shown(t, branch.threadId)).toEqual([legacy]);
      await lock(t, branch.threadId);
      // No row proves whose a pre-ship file is, and a row with no threadIds
      // can't say which other chats or queued turns name it.
      expect(await exists(t, legacy)).toBe(true);
    },
  );

  async function shownMessage(t: T, threadId: Id<"threads">) {
    return await t.run(async (ctx) => {
      const message = (await ctx.db.query("messages").collect()).find(
        (m) => m.threadId === threadId && (m.attachments?.length ?? 0) > 0,
      );
      return message!._id;
    });
  }

  test("an old file whose branch family can't be read within bounds is kept", async () => {
    const t = setup();
    const legacy = await recordedLegacy(t);
    const { threadId } = await seededChat(t, legacy);
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("threads", { userId: "ann", title: `Chat ${i}`, createdAt: 10 + i, updatedAt: 10 + i });
      }
    });
    await lock(t, threadId);
    expect(await shown(t, threadId)).toEqual([]);
    expect(await exists(t, legacy)).toBe(true);
  });

  test("a background paint shown in its chat's phase survives locking a chat it was re-sent in; branches count too", async () => {
    const t = setup();
    await seats(t);
    const painted = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const art = await paintedReply(t, painted);
    const phase = (await t.run(async (ctx) => ctx.db.get(art.assistantId)))?.phases?.[0];
    expect(phase).toEqual(expect.objectContaining({ kind: "image", storageIds: [painted] }));
    expect((await rowOf(t, painted))?.threadIds).toEqual([art.threadId]);

    const resent = await send(t, painted);
    await lock(t, resent.threadId);
    expect(await exists(t, painted)).toBe(true);
    expect((await rowOf(t, painted))?.threadIds).toEqual([art.threadId]);

    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId: art.threadId, messageId: art.assistantId });
    expect((await rowOf(t, painted))?.threadIds).toEqual([art.threadId, branch.threadId]);
    await lock(t, art.threadId);
    expect(await exists(t, painted)).toBe(true);
    // The last chat showing it: the lock clears its phases and deletes the bytes.
    await lock(t, branch.threadId);
    expect(await exists(t, painted)).toBe(!DELETES);
  });

  test("an old file is kept when its branch family has an image phase from before phases named their files", async () => {
    const t = setup();
    await seats(t);
    const oldImage = await recordedLegacy(t, "image/gif");
    const oldPdf = await recordedLegacy(t);
    const source = await paintedReply(t);
    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId: source.threadId, messageId: source.assistantId });
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        threadId: branch.threadId,
        userId: "ann",
        role: "user",
        content: "these",
        createdAt: 10,
        updatedAt: 10,
        attachments: [attachment(oldImage), { ...attachment(oldPdf), id: "att_2" }],
      });
    });
    await lock(t, branch.threadId);
    // Rows from before chats were tracked are never deleted by a lock.
    expect(await exists(t, oldImage)).toBe(true);
    expect(await exists(t, oldPdf)).toBe(true);
  });

  test("a deleted chat in the middle of a branch chain keeps an old file for the branch past it", async () => {
    const t = setup();
    const legacy = await recordedLegacy(t);
    const { threadId: root, messageId } = await seededChat(t, legacy);
    const ann = t.withIdentity(as("ann"));
    const child = await ann.mutation(api.threads.branchThread, { threadId: root, messageId });
    const grandchild = await ann.mutation(api.threads.branchThread, {
      threadId: child.threadId,
      messageId: await shownMessage(t, child.threadId),
    });
    await ann.mutation(api.threads.deleteThread, { threadId: child.threadId });
    await lock(t, root);
    expect(await shown(t, grandchild.threadId)).toEqual([legacy]);
    expect(await exists(t, legacy)).toBe(true);
  });

  test("the check never runs a lock out of reads: it stops with the reserve left and keeps the file", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    streaming.register(t);
    const storageId = await uploadAs(t, "ann");
    const first = await send(t, storageId);
    const second = await send(t, storageId);
    // 18 MB of earlier history in the second chat, read before its attachment.
    for (let batch = 0; batch < 6; batch += 1) {
      await t.run(async (ctx) => {
        for (let i = 0; i < 5; i += 1) {
          await ctx.db.insert("messages", {
            threadId: second.threadId,
            userId: "ann",
            role: "user",
            content: "x".repeat(600 * 1024),
            createdAt: batch * 5 + i + 1,
            updatedAt: 1,
          });
        }
      });
    }
    await lock(t, first.threadId);
    expect(await shown(t, first.threadId)).toEqual([]);
    expect(await exists(t, storageId)).toBe(true);
    expect((await rowOf(t, storageId))?.threadIds).toEqual([second.threadId]);
  });

  test("phase storage ids are server-only: a client can't write phases at all, so a lock can't delete another user's file", async () => {
    const t = setup();
    await seats(t);
    // Gus's file from before upload records (no row), and a recorded one.
    const gusOld = await unrecorded(t);
    const gusNew = await uploadAs(t, "gus");
    const reply = await paintedReply(t);
    const ann = t.withIdentity(as("ann"));
    // updateAssistantMessage is Stop only: phases are refused by its validator.
    await expect(
      ann.mutation(api.messages.updateAssistantMessage, {
        threadId: reply.threadId,
        messageId: reply.assistantId,
        status: "stopped",
        phases: [{ kind: "image", images: ["https://files.test/x.png"], storageIds: [gusOld, gusNew], ok: true }],
      } as never),
    ).rejects.toThrow(/phases/);
    // Image phases are server-owned: the row keeps the one the server wrote.
    const saved = (await t.run(async (ctx) => ctx.db.get(reply.assistantId)))?.phases?.[0];
    expect(saved).toEqual({ kind: "image", prompt: "a van", images: ["https://files.test/old.png"], ok: true });
    await lock(t, reply.threadId);
    expect(await exists(t, gusOld)).toBe(true);
    expect(await exists(t, gusNew)).toBe(true);
  });

  test("a client rewriting a finished image phase keeps the server's storage ids", async () => {
    const t = setup();
    await seats(t);
    const painted = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const gusFile = await uploadAs(t, "gus");
    const art = await paintedReply(t, painted);
    await expect(
      t.withIdentity(as("ann")).mutation(api.messages.updateAssistantMessage, {
        threadId: art.threadId,
        messageId: art.assistantId,
        status: "complete",
        phases: [
          { kind: "image", prompt: "a van", images: ["https://files.test/van.png"], storageIds: [gusFile], ok: true },
        ],
      } as never),
    ).rejects.toThrow(/Validator error/);
    const saved = (await t.run(async (ctx) => ctx.db.get(art.assistantId)))?.phases?.[0];
    expect(saved).toEqual(expect.objectContaining({ storageIds: [painted] }));
  });

  test("a client adding, reordering or inventing image phase URLs can't strip the server's ids", async () => {
    const t = setup();
    await seats(t);
    const store = () =>
      t.mutation(internal.uploads.ownership.storeServerFileInternal, { userId: "ann", bytes: png(), contentType: "image/png" });
    const [first, second] = [await store(), await store()];
    const { threadId, assistantId } = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Art", createdAt: 1, updatedAt: 1 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "complete",
        phases: [{ kind: "image" as const, pending: true, prompt: "two vans" }],
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId, assistantId };
    });
    await t.mutation(internal.inference.finalizeLastPendingImage, {
      assistantId,
      prompt: "two vans",
      images: ["https://files.test/a.png", "https://files.test/b.png"],
      ok: true,
      storageIds: [first, second],
      ownerUserId: "ann",
    });
    const server = (await t.run(async (ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(server).toEqual(expect.objectContaining({ storageIds: [first, second] }));
    const ann = t.withIdentity(as("ann"));
    const edits = [
      // Adds a URL.
      [{ kind: "image" as const, images: ["https://files.test/a.png", "https://files.test/b.png", "https://x.test/c.png"] }],
      // Reorders them.
      [{ kind: "image" as const, images: ["https://files.test/b.png", "https://files.test/a.png"] }],
      // Invents a second image phase and adds a search phase.
      [
        { kind: "image" as const, images: ["https://files.test/a.png"] },
        { kind: "image" as const, images: ["https://x.test/new.png"], storageIds: [first] },
        { kind: "search" as const, query: "vans", sources: 0 },
      ],
    ];
    for (const phases of edits) {
      await expect(
        ann.mutation(api.messages.updateAssistantMessage, {
          threadId,
          messageId: assistantId,
          status: "stopped",
          phases,
        } as never),
      ).rejects.toThrow(/phases/);
      const saved = (await t.run(async (ctx) => ctx.db.get(assistantId)))?.phases ?? [];
      expect(saved).toEqual([server]);
    }
  });

  test("a chat listed on the row whose image phase names no files still keeps an image on lock elsewhere", async () => {
    const t = setup();
    await seats(t);
    const painted = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const art = await paintedReply(t, painted);
    const resent = await send(t, painted);
    // As if the phase had lost its ids (an older write): it may still show the file.
    await t.run(async (ctx) => {
      await ctx.db.patch(art.assistantId, {
        phases: [{ kind: "image", prompt: "a van", images: ["https://files.test/van.png"], ok: true }],
      });
    });
    await lock(t, resent.threadId);
    expect(await exists(t, painted)).toBe(true);
    expect((await rowOf(t, painted))?.threadIds).toEqual([art.threadId]);
  });

  test("a generated image used as a skill logo survives locking the last chat that shows it", async () => {
    const t = setup();
    await seats(t);
    const painted = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    const art = await paintedReply(t, painted);
    await t.withIdentity(as("ann")).mutation(api.skills.create, skillArgs(painted));
    expect((await rowOf(t, painted))?.branding).toBe(true);
    await lock(t, art.threadId);
    expect(await exists(t, painted)).toBe(true);
    expect((await rowOf(t, painted))?.threadIds).toEqual([]);
  });

  test("an old file already used as an integration logo before the flag is kept", async () => {
    const t = setup();
    const logo = await uploadAs(t, "ann", "branding");
    await t.withIdentity(as("ann")).mutation(api.integrations.create, integrationArgs(logo));
    // As if both were written before chats and branding were tracked.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("uploads").collect()).find((r) => r.storageId === logo)!;
      await ctx.db.replace(row._id, { storageId: logo, userId: "ann", claimedAt: row.claimedAt, attachedAt: 1 });
    });
    const { threadId } = await seededChat(t, logo);
    await lock(t, threadId);
    expect(await exists(t, logo)).toBe(true);
  });

  test("someone else's file is still never deleted by a lock", async () => {
    const t = setup();
    const gusFile = await uploadAs(t, "gus");
    const { threadId } = await seededChat(t, gusFile);
    await lock(t, threadId);
    expect(await exists(t, gusFile)).toBe(true);
    expect(await rowOf(t, gusFile)).toEqual(expect.objectContaining({ userId: "gus" }));
  });
});

describe("a generated image always has a row the sweep can see", () => {
  const later = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + UPLOAD_CLAIM_WINDOW_MS + 60_000);
  const png = () => new TextEncoder().encode("png bytes").buffer as ArrayBuffer;

  async function reply(t: T) {
    await seats(t);
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Art", createdAt: 1, updatedAt: 1 });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: 2,
        updatedAt: 2,
      });
      return { threadId, assistantId };
    });
  }

  const imageAttachment = (storageId: Id<"_storage">) => ({
    id: "img_1",
    name: "generated-image.png",
    size: 9,
    type: "image/png",
    storageId,
  });

  test("stored with a pending row in one step; landing keeps it and records the chat", async () => {
    const t = setup();
    const { threadId, assistantId } = await reply(t);
    const storageId = await t.mutation(internal.inference.storeGeneratedImage, {
      assistantId,
      bytes: png(),
      contentType: "image/png",
    });
    expect(storageId).not.toBeNull();
    const pending = (await uploadRows(t))[0];
    expect(pending).toEqual(expect.objectContaining({ storageId, userId: "ann", threadIds: [] }));
    expect(pending.attachedAt).toBeUndefined();
    await t.mutation(internal.inference.attachGeneratedImage, { assistantId, attachment: imageAttachment(storageId!) });
    expect((await uploadRows(t))[0]).toEqual(
      expect.objectContaining({ attachedAt: expect.any(Number), threadIds: [threadId] }),
    );
    later();
    await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(await exists(t, storageId!)).toBe(true);
  });

  test("a reply deleted or retried mid-paint: the stored image is swept, and attaching doesn't fail", async () => {
    const t = setup();
    const { assistantId } = await reply(t);
    const storageId = await t.mutation(internal.inference.storeGeneratedImage, {
      assistantId,
      bytes: png(),
      contentType: "image/png",
    });
    await t.run(async (ctx) => ctx.db.delete(assistantId));
    await t.mutation(internal.inference.attachGeneratedImage, { assistantId, attachment: imageAttachment(storageId!) });
    expect((await uploadRows(t))[0]?.attachedAt).toBeUndefined();
    later();
    await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(await exists(t, storageId!)).toBe(false);
    expect(await uploadRows(t)).toHaveLength(0);
  });

  test("a reply already gone stores nothing; a big image stored first is deleted at once", async () => {
    const t = setup();
    const { assistantId } = await reply(t);
    await t.run(async (ctx) => ctx.db.delete(assistantId));
    expect(
      await t.mutation(internal.inference.storeGeneratedImage, { assistantId, bytes: png(), contentType: "image/png" }),
    ).toBeNull();
    const big = await t.run(async (ctx) => ctx.storage.store(new Blob(["big png"], { type: "image/png" })));
    expect(await t.mutation(internal.inference.adoptGeneratedImage, { assistantId, storageId: big })).toBeNull();
    expect(await exists(t, big)).toBe(false);
    expect(await uploadRows(t)).toHaveLength(0);
  });

  test("a big image for a live reply gets a pending row right after it is stored", async () => {
    const t = setup();
    const { assistantId } = await reply(t);
    const big = await t.run(async (ctx) => ctx.storage.store(new Blob(["big png"], { type: "image/png" })));
    expect(await t.mutation(internal.inference.adoptGeneratedImage, { assistantId, storageId: big })).toBe(big);
    expect((await uploadRows(t))[0]).toEqual(expect.objectContaining({ storageId: big, userId: "ann" }));
    expect((await uploadRows(t))[0]?.attachedAt).toBeUndefined();
  });

  test("image worker files are stored with their pending row in one step", async () => {
    const t = setup();
    const storageId = await t.mutation(internal.uploads.ownership.storeServerFileInternal, {
      userId: "ann",
      bytes: png(),
      contentType: "image/png",
    });
    expect(await exists(t, storageId)).toBe(true);
    expect((await uploadRows(t))[0]).toEqual(expect.objectContaining({ storageId, userId: "ann", threadIds: [] }));
    later();
    await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    expect(await exists(t, storageId)).toBe(false);
  });
});

describe("a big server-made file that can't be registered", () => {
  function fakeCtx(steps: string[], orphanFails = false) {
    return {
      storage: {
        store: async () => {
          steps.push("store");
          return "big_1" as Id<"_storage">;
        },
        delete: async (id: Id<"_storage">) => {
          steps.push(`delete ${id}`);
        },
      },
      runMutation: async (_ref: unknown, args: { storageId: string; userId: string }) => {
        if (orphanFails) throw new Error("db down");
        steps.push(`orphan ${args.storageId} ${args.userId}`);
        return null;
      },
    } as unknown as Parameters<typeof storeThenRegister>[0];
  }
  const failing = async () => {
    throw new Error("adopt failed");
  };

  test("gets an expired row, then its bytes are deleted, and the error still surfaces", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const steps: string[] = [];
    await expect(storeThenRegister(fakeCtx(steps), "ann", new Blob(["big"]), failing)).rejects.toThrow("adopt failed");
    expect(steps).toEqual(["store", "orphan big_1 ann", "delete big_1"]);
  });

  test("a failed expired row still tries the delete", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const steps: string[] = [];
    await expect(storeThenRegister(fakeCtx(steps, true), "ann", new Blob(["big"]), failing)).rejects.toThrow(
      "adopt failed",
    );
    expect(steps).toEqual(["store", "delete big_1"]);
  });

  test("registered normally: nothing extra", async () => {
    const steps: string[] = [];
    expect(await storeThenRegister(fakeCtx(steps), "ann", new Blob(["big"]), async (id) => id)).toBe("big_1");
    expect(steps).toEqual(["store"]);
  });
});

describe("rollback reconcile runs in batches", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("untrackAfterRollback schedules itself until every row is legacy; health pages through", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i < 450; i += 1) {
        const storageId = await ctx.storage.store(new Blob([`f${i}`]));
        await ctx.db.insert("uploads", {
          storageId,
          userId: "ann",
          claimedAt: 1,
          attachedAt: 1,
          ...(i % 3 === 0 ? {} : { threadIds: [] }),
          ...(i === 1 ? { threadsOverflow: true } : {}),
        });
      }
    });
    expect(await t.query(internal.uploads.migrate.trackingHealth, {})).toEqual(
      expect.objectContaining({ tracked: 300, legacy: 150, isDone: true }),
    );
    expect(await t.mutation(internal.uploads.migrate.untrackAfterRollback, {})).toEqual(
      expect.objectContaining({ done: false }),
    );
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.query(internal.uploads.migrate.trackingHealth, {})).toEqual(
      expect.objectContaining({ tracked: 0, legacy: 450, isDone: true }),
    );
    expect((await uploadRows(t)).some((row) => row.threadsOverflow !== undefined)).toBe(false);
  });

  test("trackingHealth pages by Convex's cursor: rows written in one mutation across page boundaries are all counted", async () => {
    const t = setup();
    const total = 2 * TRACKING_HEALTH_PAGE + 300;
    // One mutation, so their creation times sit as close together as they can.
    await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["f"]));
      for (let i = 0; i < total; i += 1) {
        await ctx.db.insert("uploads", { storageId, userId: "ann", claimedAt: 1, ...(i % 2 ? { threadIds: [] } : {}) });
      }
    });
    const cutoff = Date.now() + 1;
    for (const before of [undefined, cutoff]) {
      let tracked = 0;
      let legacy = 0;
      let calls = 0;
      let cursor: string | null = null;
      for (;;) {
        const page: { tracked: number; legacy: number; isDone: boolean; continueCursor: string } = await t.query(
          internal.uploads.migrate.trackingHealth,
          { cursor, ...(before === undefined ? {} : { before }) },
        );
        expect(page.tracked + page.legacy).toBeLessThanOrEqual(TRACKING_HEALTH_PAGE);
        tracked += page.tracked;
        legacy += page.legacy;
        calls += 1;
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
      expect(calls).toBeGreaterThanOrEqual(3);
      expect(tracked).toBe(total / 2);
      expect(legacy).toBe(total / 2);
    }
  });
});
