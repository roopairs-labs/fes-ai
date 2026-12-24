/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { UPLOAD_CLAIM_WINDOW_MS } from "./ownership";

/* Storage provenance: a client can only attach, convert or transcribe its
   own fresh upload. Pre-existing gap, fixed with a claim-on-first-use
   grace path so current and old clients keep working. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
type T = ReturnType<typeof setup>;
function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}

async function code(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data;
    return data?.code ?? `UNCODED: ${(error as Error).message}`;
  }
}

async function upload(t: T): Promise<Id<"_storage">> {
  return await t.run(async (ctx) => {
    // Seats for both people, so the suite means the same in public and
    // invite_only mode.
    if ((await ctx.db.query("memberships").first()) === null) {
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
    }
    return await ctx.storage.store(new Blob(["quote.pdf bytes"], { type: "application/pdf" }));
  });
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

async function userMessages(t: T, userId: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((m) => m.role === "user" && m.userId === userId),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("send", () => {
  test("the uploader can send their fresh file, more than once", async () => {
    const t = setup();
    const storageId = await upload(t);
    const ann = t.withIdentity(as("ann"));
    await ann.mutation(api.messages.sendUserMessage, { content: "price this", attachments: [attachment(storageId)] });
    await ann.mutation(api.messages.sendUserMessage, { content: "and again", attachments: [attachment(storageId)] });
    expect(await uploadRows(t)).toEqual([expect.objectContaining({ storageId, userId: "ann" })]);
    expect(await userMessages(t, "ann")).toHaveLength(2);
  });

  test("someone else's file is refused, and nothing is written", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "mine",
      attachments: [attachment(storageId)],
    });
    expect(
      await code(
        t.withIdentity(as("gus")).mutation(api.messages.sendUserMessage, {
          content: "steal",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("ATTACHMENT_UNAVAILABLE");
    expect(await userMessages(t, "gus")).toHaveLength(0);
  });

  test("an unclaimed file older than the window is refused (old ids can't be claimed)", async () => {
    const t = setup();
    const storageId = await upload(t);
    const later = Date.now() + UPLOAD_CLAIM_WINDOW_MS + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    expect(
      await code(
        t.withIdentity(as("gus")).mutation(api.messages.sendUserMessage, {
          content: "old link",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("ATTACHMENT_EXPIRED");
    expect(await uploadRows(t)).toHaveLength(0);
    const message = await t
      .withIdentity(as("ann"))
      .mutation(api.messages.sendUserMessage, { content: "old draft", attachments: [attachment(storageId)] })
      .catch((error: { data?: { message?: string } }) => error.data?.message);
    expect(message).toBe(
      "This attachment was uploaded more than an hour ago and can't be sent now. Remove it and attach the file again.",
    );
  });

  test("a deleted file is refused", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.run(async (ctx) => ctx.storage.delete(storageId));
    expect(
      await code(
        t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
          content: "gone",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("ATTACHMENT_UNAVAILABLE");
  });

  test("attachments without a storage id (inline or external) are untouched", async () => {
    const t = setup();
    await upload(t); // seats only; this file is never attached
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "inline",
      attachments: [{ id: "att_2", name: "a.png", size: 3, type: "image/png", data: "AAAA" }],
    });
    expect(await uploadRows(t)).toHaveLength(0);
    expect(await userMessages(t, "ann")).toHaveLength(1);
  });
});

describe("enqueue", () => {
  test("someone else's file can't be queued on your own chat", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "mine",
      attachments: [attachment(storageId)],
    });
    const gusThread = await t.run(async (ctx) =>
      ctx.db.insert("threads", { userId: "gus", title: "Mine", createdAt: 1, updatedAt: 1 }),
    );
    expect(
      await code(
        t.withIdentity(as("gus")).mutation(api.messageQueue.enqueue, {
          threadId: gusThread,
          content: "steal",
          attachments: [attachment(storageId)],
        }),
      ),
    ).toBe("ATTACHMENT_UNAVAILABLE");
    expect(await t.run(async (ctx) => ctx.db.query("queuedMessages").collect())).toHaveLength(0);
  });
});

describe("claimForCaller (document conversion, voice clips)", () => {
  test("claims a fresh file for the caller and refuses everyone else", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.withIdentity(as("ann")).mutation(internal.uploads.ownership.claimForCaller, { storageIds: [storageId] });
    expect(
      await code(
        t.withIdentity(as("gus")).mutation(internal.uploads.ownership.claimForCaller, { storageIds: [storageId] }),
      ),
    ).toBe("ATTACHMENT_UNAVAILABLE");
    expect(await code(t.mutation(internal.uploads.ownership.claimForCaller, { storageIds: [storageId] }))).toBe(
      "NOT_SIGNED_IN",
    );
  });
});

describe("register, generated files, deletes and legacy flows", () => {
  const HOUR_AND_A_BIT = 61 * 60 * 1000;

  async function seededThread(t: T, storageId: Id<"_storage">) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Quote",
        createdAt: 1,
        updatedAt: 1,
      });
      const userMessage = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content: "price this",
        createdAt: 2,
        updatedAt: 2,
        attachments: [attachment(storageId)],
      });
      const assistant = await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "done",
        status: "complete",
        createdAt: 3,
        updatedAt: 3,
      });
      return { threadId, userMessage, assistant };
    });
  }

  test("the composer's register binds a fresh upload; nobody else can take it", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.withIdentity(as("ann")).mutation(api.uploads.ownership.register, { storageId });
    expect(
      await code(t.withIdentity(as("gus")).mutation(api.uploads.ownership.register, { storageId })),
    ).toBe("ATTACHMENT_UNAVAILABLE");
    // Registered files never expire for their owner.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * 24 * 60 * 60 * 1000);
    await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
      content: "days later",
      attachments: [attachment(storageId)],
    });
    expect(await userMessages(t, "ann")).toHaveLength(1);
  });

  test("the unclaimed window is one hour", async () => {
    const t = setup();
    const storageId = await upload(t);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + HOUR_AND_A_BIT);
    expect(
      await code(t.withIdentity(as("ann")).mutation(api.uploads.ownership.register, { storageId })),
    ).toBe("ATTACHMENT_EXPIRED");
  });

  test("a generated image is owned by its chat's owner and can't be claimed by another member", async () => {
    const t = setup();
    const storageId = await upload(t);
    const { assistant } = await seededThread(t, await upload(t));
    await t.mutation(internal.inference.attachGeneratedImage, {
      assistantId: assistant,
      attachment: { id: "img_1", name: "generated-image.png", size: 3, type: "image/png", storageId },
    });
    expect(
      (await uploadRows(t)).filter((row) => row.storageId === storageId),
    ).toEqual([expect.objectContaining({ userId: "ann" })]);
    for (const call of [
      t.withIdentity(as("gus")).mutation(api.uploads.ownership.register, { storageId }),
      t.withIdentity(as("gus")).mutation(api.messages.sendUserMessage, {
        content: "steal",
        attachments: [attachment(storageId)],
      }),
    ]) {
      expect(await code(call)).toBe("ATTACHMENT_UNAVAILABLE");
    }
  });

  test("the image worker's registration records the painter as owner", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.mutation(internal.uploads.ownership.registerServerFilesInternal, {
      userId: "ann",
      storageIds: [storageId],
    });
    expect(
      await code(t.withIdentity(as("gus")).mutation(api.uploads.ownership.register, { storageId })),
    ).toBe("ATTACHMENT_UNAVAILABLE");
  });

  test("transcription can't delete someone else's file", async () => {
    const t = setup();
    const storageId = await upload(t);
    await t.withIdentity(as("ann")).mutation(api.uploads.ownership.register, { storageId });
    expect(
      await code(
        t.withIdentity(as("gus")).action(api.transcription.transcribe, { clip: storageId, mimeType: "audio/webm" }),
      ),
    ).toBe("ATTACHMENT_UNAVAILABLE");
    expect(
      await t.withIdentity(as("gus")).mutation(internal.uploads.ownership.deleteOwnedFile, { storageId }),
    ).toBe(false);
    expect(await t.run(async (ctx) => ctx.db.system.get(storageId))).not.toBeNull();
    expect(
      await t.withIdentity(as("ann")).mutation(internal.uploads.ownership.deleteOwnedFile, { storageId }),
    ).toBe(true);
    expect(await t.run(async (ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  test("an incognito purge never deletes a file recorded as someone else's", async () => {
    const t = setup();
    const gusFile = await upload(t);
    await t.withIdentity(as("gus")).mutation(api.uploads.ownership.register, { storageId: gusFile });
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
    expect(await t.run(async (ctx) => ctx.db.system.get(gusFile))).not.toBeNull();
  });

  test.each(["claimed", "legacy unclaimed"])(
    "edit, retry and branch still work on a chat with an older %s file",
    async (kind) => {
      const t = setup();
      const storageId = await upload(t);
      if (kind === "claimed") {
        await t.withIdentity(as("ann")).mutation(api.uploads.ownership.register, { storageId });
      }
      const { threadId, userMessage } = await seededThread(t, storageId);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 24 * 60 * 60 * 1000);
      const ann = t.withIdentity(as("ann"));
      await ann.mutation(api.messages.updateUserMessage, { threadId, messageId: userMessage, content: "price this, edited" });
      await ann.mutation(api.messages.prepareAssistantRetryFromUser, { threadId, userMessageId: userMessage });
      const branch = await ann.mutation(api.threads.branchThread, { threadId, messageId: userMessage });
      expect(branch).toBeTruthy();
      const copies = await t.run(async (ctx) =>
        (await ctx.db.query("messages").collect()).filter(
          (m) => m.role === "user" && m.attachments?.[0]?.storageId === storageId,
        ),
      );
      expect(copies.length).toBeGreaterThanOrEqual(2);
    },
  );
});
