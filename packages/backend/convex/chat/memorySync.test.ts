/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

/* What "Sync past chats" hands to memory, and what removing a synced chat
   takes back out. Supermemory is a stand-in that keeps each person's
   documents in their own namespace, as the real service does. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const identity = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

function fakeSupermemory(seed: Record<string, string[]> = {}) {
  const documents = new Map(Object.entries(seed).map(([owner, ids]) => [owner, new Set(ids)]));
  const uploads: string[] = [];
  const remove = (owners: Iterable<Set<string>>, ids: string[]) => {
    let count = 0;
    for (const owned of owners) for (const id of ids) if (owned.delete(id)) count += 1;
    return Response.json({ count, errors: ids.slice(count).map((id) => ({ id, error: "not found" })) });
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (init?.method === "POST" && pathname === "/v3/documents") {
      uploads.push(body.content);
      return Response.json({ id: "doc", status: "queued" });
    }
    if (init?.method === "DELETE" && pathname.startsWith("/v3/documents/")) {
      return remove(documents.values(), [decodeURIComponent(pathname.split("/").pop()!)]);
    }
    const scoped = pathname.match(/^\/ns\/([^/]+)\/document$/);
    if (init?.method === "DELETE" && scoped) {
      const owned = documents.get(decodeURIComponent(scoped[1]!));
      return remove(owned ? [owned] : [], body.ids);
    }
    return Response.json({});
  });
  return { uploads, holds: (owner: string) => [...(documents.get(owner) ?? [])] };
}

async function chat(t: T, title: string, fields: Partial<Doc<"threads">> = {}) {
  await t.run(async (ctx) => {
    const at = Date.now() - 60_000;
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title,
      createdAt: at,
      updatedAt: at,
      ...fields,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "user",
      content: `${title} text`,
      createdAt: at,
      updatedAt: at,
    });
  });
}

const LOCK: Doc<"threads">["lock"] = {
  version: 1,
  salt: "salt",
  iterations: 600_000,
  passwordWrapped: "iv.sealed",
  recoveryWrapped: "iv.sealed",
};

beforeEach(() => {
  vi.stubEnv("SUPERMEMORY_API_KEY", "sm-" + "test-key");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Sync past chats", () => {
  async function sync(t: T) {
    const { runId, reason } = await t.mutation(internal.memoryIndex.beginRun, { userId: "ann" });
    if (runId) await t.action(internal.memoryIndex.processRun, { runId });
    return reason;
  }

  test("only ordinary chats are uploaded", async () => {
    const t = setup();
    const memory = fakeSupermemory();
    await chat(t, "Ordinary");
    await chat(t, "Incognito", { incognito: true });
    await chat(t, "Locked", { lock: LOCK });

    await sync(t);

    expect(memory.uploads).toHaveLength(1);
    expect(memory.uploads[0]).toContain("Ordinary text");
  });

  test("with nothing else to upload there is nothing to sync", async () => {
    const t = setup();
    const memory = fakeSupermemory();
    await chat(t, "Incognito", { incognito: true });
    await chat(t, "Locked", { lock: LOCK });

    expect(await sync(t)).toBe("empty");
    expect(memory.uploads).toEqual([]);
  });
});

describe("removing a synced chat", () => {
  test("takes it out of the person's own memory", async () => {
    const t = setup();
    const memory = fakeSupermemory({ ann: ["doc_1", "doc_2"] });

    await t.withIdentity(identity("ann")).action(api.userMemory.deleteSource, { id: "doc_1" });

    expect(memory.holds("ann")).toEqual(["doc_2"]);
  });

  test("reaches only the caller's memory, and says so when nothing was removed", async () => {
    const t = setup();
    const memory = fakeSupermemory({ ann: ["doc_1"], bob: ["doc_2"] });

    await expect(
      t.withIdentity(identity("bob")).action(api.userMemory.deleteSource, { id: "doc_1" }),
    ).rejects.toThrow("Couldn't remove that chat. Try again.");

    expect(memory.holds("ann")).toEqual(["doc_1"]);
  });
});
