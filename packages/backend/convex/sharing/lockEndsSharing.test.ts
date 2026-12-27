/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { decideThreadAccess } from "./threadAccess";

/* Locking a chat ends its sharing for good. Once the lock comes off, only the
   owner can open the chat, until they share it again. */

const modules = import.meta.glob("/convex/**/*.ts");
const ANN = { subject: "ann", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|ann" };
const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

beforeEach(() => {
  vi.stubEnv("FES_THREAD_AUDIENCES", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test.each(["workspace", "team"] as const)("a chat shared with a %s stays closed after a lock comes off", async (audience) => {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    const now = Date.now();
    const at = { createdAt: now, updatedAt: now };
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme HVAC", ownerUserId: "ann", createdAt: now, kind: "company" });
    for (const [userId, role] of [["ann", "owner"], ["cat", "member"]] as const) {
      await ctx.db.insert("memberships", { workspaceId, userId, email: `${userId}@acme.test`, role, status: "active", ...at });
    }
    const teamId = await ctx.db.insert("teams", { workspaceId, name: "Install", createdBy: "ann", createdAt: now });
    await ctx.db.insert("teamMembers", { teamId, workspaceId, userId: "cat", active: true, addedBy: "ann", addedAt: now });
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler quote",
      workspaceId,
      audience,
      ...(audience === "team" ? { teamId } : {}),
      shareId: "sharedchat01",
      ...at,
    });
    await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "Price a fan motor", ...at });
    return threadId;
  });
  const mayRead = (userId: string) =>
    t.run(async (ctx) => (await decideThreadAccess(ctx, await ctx.db.get(threadId), userId, "read")).allowed);
  const bodies = (content: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()).map(
        ({ _id, updatedAt }) => ({ messageId: _id, updatedAt, content }),
      ),
    );
  expect(await mayRead("cat")).toBe(true);

  await t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: await bodies(SEALED),
  });
  expect(await mayRead("cat")).toBe(false);

  await t.withIdentity(ANN).mutation(api.lockedThreads.removeLock, {
    threadId,
    title: "Walk-in cooler quote",
    bodies: await bodies("Price a fan motor"),
  });
  expect(await mayRead("cat")).toBe(false);
  expect(await mayRead("ann")).toBe(true);
  const thread = await t.run((ctx) => ctx.db.get(threadId));
  expect([thread?.audience, thread?.teamId, thread?.shareId]).toEqual([undefined, undefined, undefined]);
});
