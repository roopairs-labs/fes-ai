/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { autumnFixture } from "../../tests/fixtures/autumn";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { workspaceBillingTarget } from "../billing/workspace";
import schema from "../schema";

/* Background jobs that call a provider for one user re-check that user's
   access right before they dispatch: the image painter, thread compaction,
   the memory sync, title generation and the post-turn finalize. A removed
   member's job settles without any provider traffic. Billing for work
   already done still settles. */

const modules = import.meta.glob("/convex/**/*.ts");
// Fakes, split so the secret scan doesn't read them as real keys.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const SUPERMEMORY_KEY = "sm-" + "test-key";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

function providerResponse(input: RequestInfo | URL, init?: RequestInit) {
  if (new URL(String(input)).hostname === "api.useautumn.com") {
    return autumnFixture(new Request(input, init), { features: { usage: { balance: 1 } } });
  }
  return Response.json({ id: "ok" });
}

function recordFetches() {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    providerResponse(input, init),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const urls = (fetch: ReturnType<typeof recordFetches>) =>
  fetch.mock.calls.map(([input]) => String(input));

async function seed(t: T, opts: { removed?: boolean; longThread?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: opts.removed ? "removed" : "active",
      createdAt: now,
      updatedAt: now,
    });
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "New Thread",
      titleStatus: "generating",
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    });
    const body = opts.longThread ? "walk-in cooler readings ".repeat(25_000) : "walk-in at 50F";
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "user",
      content: body,
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "Checking the cooler.",
      createdAt: now - 4_000,
      updatedAt: now - 4_000,
      status: "complete",
      streamId: "stream_1",
      billingWorkspaceId: workspaceId,
      phases: [{ kind: "image", prompt: "a cooler", pending: true }],
    });
    return { seat, threadId, assistantId, workspaceId };
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
  vi.stubEnv("SUPERMEMORY_API_KEY", SUPERMEMORY_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("image painter", () => {
  test("a removed member's paint never reaches the provider and the card settles", async () => {
    const t = setup();
    const { threadId, assistantId } = await seed(t, { removed: true });
    const fetch = recordFetches();
    await t.action(internal.imageWorker.paintImage, {
      assistantId,
      threadId,
      userId: "bob",
      prompt: "a cooler",
      callIdx: 0,
      streamId: "stream_1",
      billingKey: "bill_1",
    });
    expect(urls(fetch).filter((url) => url.includes("openrouter.ai"))).toEqual([]);
    const phase = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(phase).toMatchObject({ kind: "image", ok: false });
    expect((phase as { pending?: boolean }).pending).toBeFalsy();
  });
});

describe("thread compaction", () => {
  test("a removed member's compaction makes no model call and clears its status", async () => {
    const t = setup();
    const { threadId } = await seed(t, { removed: true, longThread: true });
    await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "compacting" }));
    const fetch = recordFetches();
    await t.action(internal.compaction.runCompaction, { threadId, customerId: "bob" });
    expect(urls(fetch)).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus).toBe("idle");
  });

  test("maybeScheduleCompaction schedules nothing for a removed member", async () => {
    const t = setup();
    const { threadId } = await seed(t, { removed: true, longThread: true });
    const result = await t.mutation(internal.compaction.maybeScheduleCompaction, {
      threadId,
      customerId: "bob",
    });
    expect(result).toEqual({ scheduled: false });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus).toBeUndefined();
  });

  test("still a member: a long thread is scheduled", async () => {
    const t = setup();
    const { threadId } = await seed(t, { longThread: true });
    const result = await t.mutation(internal.compaction.maybeScheduleCompaction, {
      threadId,
      customerId: "bob",
    });
    expect(result).toEqual({ scheduled: true });
  });
});

/** Removes the member while Supermemory's settings PATCH is in flight: after
 *  every earlier access check passed, right before the document POST. Fresh
 *  modules so the once-per-isolate settings call really happens. */
function revokeDuringSettingsCall(t: T, seat: Id<"memberships">) {
  vi.resetModules();
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      sent.push(url);
      if (url.includes("/v3/settings")) {
        await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
      }
      return providerResponse(input, init);
    }),
  );
  return sent;
}

describe("memory sync", () => {
  test("a removed member's run uploads nothing and ends failed", async () => {
    const t = setup();
    await seed(t, { removed: true });
    const runId = await t.run((ctx) =>
      ctx.db.insert("memoryIndexRuns", {
        userId: "bob",
        status: "running",
        startedAt: Date.now(),
        cutoff: 0,
        totalThreads: 0,
        processedThreads: 0,
        addedCount: 0,
      }),
    );
    const fetch = recordFetches();
    await t.action(internal.memoryIndex.processRun, { runId });
    expect(urls(fetch).filter((url) => url.includes("supermemory"))).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(runId)))?.status).toBe("failed");
  });

  test("access lost partway: threads after the loss are not uploaded", async () => {
    const t = setup();
    const { seat } = await seed(t);
    // A second thread, so the run has two uploads to make.
    await t.run(async (ctx) => {
      const now = Date.now();
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Second",
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "user",
        content: "ice machine",
        createdAt: now,
        updatedAt: now,
      });
    });
    const runId = await t.run((ctx) =>
      ctx.db.insert("memoryIndexRuns", {
        userId: "bob",
        status: "running",
        startedAt: Date.now(),
        cutoff: 0,
        totalThreads: 0,
        processedThreads: 0,
        addedCount: 0,
      }),
    );
    const uploads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/v3/documents")) {
          uploads.push(url);
          // The first upload lands, then the seat goes.
          await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
        }
        return Response.json({ id: "doc_1" });
      }),
    );
    await t.action(internal.memoryIndex.processRun, { runId });
    expect(uploads).toHaveLength(1);
    expect((await t.run((ctx) => ctx.db.get(runId)))?.status).toBe("failed");
  });

  test("removed between the transcript read and the upload: the POST never goes out", async () => {
    const t = setup();
    const { seat } = await seed(t);
    const runId = await t.run((ctx) =>
      ctx.db.insert("memoryIndexRuns", {
        userId: "bob",
        status: "running",
        startedAt: Date.now(),
        cutoff: 0,
        totalThreads: 0,
        processedThreads: 0,
        addedCount: 0,
      }),
    );
    const sent = revokeDuringSettingsCall(t, seat);
    await t.action(internal.memoryIndex.processRun, { runId });
    expect(sent.some((url) => url.includes("/v3/settings"))).toBe(true);
    expect(sent.filter((url) => url.includes("/v3/documents"))).toEqual([]);
    const run = await t.run((ctx) => ctx.db.get(runId));
    expect(run?.status).toBe("failed");
    expect(run?.addedCount).toBe(0);
  });
});

describe("post-turn finalize", () => {
  async function openReceipt(t: T, assistantId: Id<"messages">, workspaceId?: Id<"workspaces">) {
    const chargeId = await t.mutation(internal.usageLedger.openCharge, {
      ...(workspaceId ? workspaceBillingTarget(workspaceId) : { customerId: "bob" }),
      idempotencyKey: `${assistantId}:stream_1:ai`,
      feature: "ai_cost",
      amount: 0.02,
      source: "assistant_turn",
    });
    expect(chargeId).not.toBeNull();
    return { chargeId };
  }

  function finalizeArgs(threadId: Id<"threads">, assistantId: Id<"messages">) {
    return {
      assistantId,
      threadId,
      streamId: "stream_1",
      customerId: "bob",
      model: "Auto",
      isPaid: true,
      incognito: false,
      memoryActive: true,
      memoryContainerTag: "bob",
      usageFactor: 1,
      scaleFreeMessages: false,
      thinking: false,
      search: false,
      latencyMs: 1200,
      cost: 0.02,
      text: "The cooler is at 50F.",
      latestUserText: "check the walk-in",
      analyticsInput: [],
    };
  }

  test("after revocation: no memory upload, no compaction, but the turn still bills", async () => {
    const t = setup();
    const { seat, threadId, assistantId, workspaceId } = await seed(t, { longThread: true });
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
    const chargeReceipt = await openReceipt(t, assistantId, workspaceId);
    await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
    const fetch = recordFetches();
    await t.action(internal.inference.finalizeAssistantTurn, {
      ...finalizeArgs(threadId, assistantId), billingWorkspaceId: workspaceId, chargeReceipt,
    });
    expect(urls(fetch).filter((url) => url.includes("supermemory"))).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus).toBeUndefined();
    const charges = await t.run((ctx) => ctx.db.query("usageCharges").collect());
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      ...workspaceBillingTarget(workspaceId), source: "assistant_turn", status: "settled",
    });
    const track = fetch.mock.calls.find(([url]) => String(url).endsWith("/v1/track"));
    expect(JSON.parse(String(track?.[1]?.body))).toMatchObject({
      customer_id: workspaceBillingTarget(workspaceId).customerId,
      value: 0.02,
    });
  });

  test("removed during the memory write's settings call: no document POST, legacy receipt settles as saved", async () => {
    const t = setup();
    const { seat, threadId, assistantId, workspaceId } = await seed(t);
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
    const chargeReceipt = await openReceipt(t, assistantId);
    const sent = revokeDuringSettingsCall(t, seat);
    await t.action(internal.inference.finalizeAssistantTurn, {
      ...finalizeArgs(threadId, assistantId), billingWorkspaceId: workspaceId, chargeReceipt,
    });
    expect(sent.some((url) => url.includes("/v3/settings"))).toBe(true);
    expect(sent.filter((url) => url.includes("/v3/documents"))).toEqual([]);
    const charges = await t.run((ctx) => ctx.db.query("usageCharges").collect());
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ customerId: "bob", source: "assistant_turn", status: "settled" });
    expect(charges[0]?.workspaceId).toBeUndefined();
    expect(sent.some((url) => new URL(url).pathname.endsWith("/customers/bob"))).toBe(true);
  });

  test("still a member: memory upload and compaction both happen", async () => {
    const t = setup();
    const { threadId, assistantId } = await seed(t, { longThread: true });
    const fetch = recordFetches();
    await t.action(internal.inference.finalizeAssistantTurn, finalizeArgs(threadId, assistantId));
    expect(urls(fetch).some((url) => url.includes("supermemory"))).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus).toBe("compacting");
  });
});

describe("titles", () => {
  test("a removed member's new-thread title makes no call and stops the shimmer", async () => {
    const t = setup();
    const { threadId } = await seed(t, { removed: true });
    const fetch = recordFetches();
    await t.action(internal.inference.generateThreadTitle, { threadId, prompt: "walk-in at 50F" });
    expect(urls(fetch)).toEqual([]);
    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect(thread).toMatchObject({ title: "New Thread", titleStatus: "ready" });
  });

  test("a removed member's title regeneration makes no call and stops the shimmer", async () => {
    const t = setup();
    const { threadId } = await seed(t, { removed: true });
    const fetch = recordFetches();
    await t.action(internal.inference.regenerateThreadTitle, { threadId, userId: "bob" });
    expect(urls(fetch)).toEqual([]);
    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect(thread).toMatchObject({ title: "New Thread", titleStatus: "ready" });
  });
});
