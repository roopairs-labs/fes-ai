/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";

/* The free-tier claim re-reads the seat in its own transaction. When it
   refuses for access, the turn settles with the access notice right away,
   even if the seat comes back a moment later, and no model request goes
   out. The race (seat active at the turn's opening check, gone at the
   claim) is pinned by refusing only the claim's own seat read. */

const denyClaimSeat = { on: false };
vi.mock("/convex/membership/guard.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./guard")>();
  return {
    ...actual,
    isStillAllowed: async (...args: Parameters<typeof actual.isStillAllowed>) => {
      const fromClaim = new Error().stack?.includes("freeTier/usage") ?? false;
      if (denyClaimSeat.on && fromClaim) return false;
      return await actual.isStillAllowed(...args);
    },
  };
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seatBob(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});
afterEach(() => {
  denyClaimSeat.on = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a free-tier claim refused for access settles the turn with no model request", async () => {
  const t = setup();
  await seatBob(t);
  // Streamed chat steps only: the title job (its own model call, gated
  // separately) may still run for a seat that is active again.
  const modelSteps: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (body.stream === true) modelSteps.push(String(input));
    return new Response("not expected", { status: 400 });
  });
  denyClaimSeat.on = true;
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "plan the cooler swap" });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const { reply, counters } = await t.run(async (ctx) => ({
    reply: (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1),
    counters: await ctx.db.query("freeUsageDaily").collect(),
  }));
  // The seat is still active here (a quick re-seat looks the same): the
  // reply settles anyway, with the notice, never left pending.
  expect(reply?.status).toBe("complete");
  expect(reply?.content).toBe(ACCESS_ENDED_NOTICE);
  // The refused reply isn't counted. The title may be, on its own row.
  expect(counters.filter(({ counter }) => !counter.startsWith("title:"))).toEqual([]);
  expect(modelSteps).toEqual([]);
});

test("settleAccessEnded settles a live reply even when the seat is active", async () => {
  const t = setup();
  await seatBob(t);
  const { assistantId } = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "t", createdAt: now, updatedAt: now });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      status: "thinking",
      streamId: "stream-1",
      createdAt: now,
      updatedAt: now,
    });
    return { assistantId };
  });
  await t.mutation(internal.membership.turnAccess.settleAccessEnded, { streamId: "stream-1", userId: "bob" });
  const row = await t.run((ctx) => ctx.db.get(assistantId));
  expect(row).toMatchObject({ status: "complete", content: ACCESS_ENDED_NOTICE });
});
