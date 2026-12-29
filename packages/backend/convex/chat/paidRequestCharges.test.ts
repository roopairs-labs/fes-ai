/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { WORKSPACE_BILLING_UNAVAILABLE } from "../billing/workspace";
import { GATE_SENTINEL_PREFIX, MODEL_IDS, REPLY_BALANCE_UNAVAILABLE, USAGE_GATE } from "../inference/billing";
import schema from "../schema";
import { addBillingSeat, seedBillingWorkspace } from "../../tests/fixtures/autumn";

/* Every paid model request is charged once: each time the model writes a
   reply in a locked chat, and each dictation. OpenRouter and Autumn answer
   from memory, so a test holds the requests that were paid for against the
   charges that left. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const REPLY_COST = 0.02;
const DICTATION_COST = 0.001;
const SEALED = "wlk1.aXY.c2VhbGVk";

/** Paid model requests that came back with an answer. */
let paid = 0;
/** Model requests the provider turns away before it answers one. */
let busy = 0;
/** Every deduction sent to Autumn, repeats included. */
let sent: { feature: string; value: number; key: string }[] = [];
let billingRequests: { path: string; customerId: string | undefined }[] = [];
const holds = new Map<string, { feature: string; value: number }>();
let customer = { plan: "turbo", usage: 5, extra: 0 };
/** Whether Autumn answers customer reads, and whether it confirms charges. */
let autumn = { reads: true, confirms: true };
/** Autumn answers a charge once this has resolved. */
let confirmation: Promise<unknown> = Promise.resolve();
/** What happens in the chat while the model writes. */
let meanwhile: () => Promise<unknown> = async () => {};

function modelReply(): Response {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: MODEL_IDS.Fast };
  const parts = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Check the fan." }, finish_reason: null }] },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: REPLY_COST },
    },
  ];
  const body = parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

const down = () => Response.json({ message: "unavailable", code: "unavailable" }, { status: 503 });

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function openRouter(path: string): Promise<Response> {
  if (path.endsWith("/key")) return Response.json({ data: { label: "test" } });
  if (busy > 0) {
    busy -= 1;
    return down();
  }
  paid += 1;
  await meanwhile();
  return path.endsWith("/audio/transcriptions")
    ? Response.json({ text: "walk-in is warm", usage: { cost: DICTATION_COST } })
    : modelReply();
}

async function autumnApi(path: string, request: Request): Promise<Response> {
  if (path.startsWith("/v1/customers")) {
    const customerId = path.split("/").at(-1);
    billingRequests.push({ path, customerId });
    if (!autumn.reads) return down();
    return Response.json({
      id: customerId,
      products: [{ id: customer.plan, status: "active" }],
      features: {
        usage: { type: "metered", balance: customer.usage },
        extra_usage: { type: "metered", balance: customer.extra },
      },
    });
  }
  const body = await request.json() as {
    customer_id?: string;
    product_id?: string;
    feature_id?: string;
    required_balance?: number;
    lock?: { lock_id: string };
    lock_id?: string;
    action?: "confirm" | "release";
    override_value?: number;
    value?: number;
    idempotency_key?: string;
  };
  billingRequests.push({ path, customerId: body.customer_id });
  if (path === "/v1/check") {
    const left: Record<string, number> = { ai_cost: customer.usage, usage: customer.usage, extra_usage: customer.extra };
    const feature = body.feature_id!;
    const amount = body.required_balance ?? 1;
    const reserved = [...holds.values()].filter((hold) => hold.feature === feature).reduce((sum, hold) => sum + hold.value, 0);
    const allowed = body.product_id ? body.product_id === customer.plan : (left[feature] ?? 0) - reserved >= amount;
    if (body.lock && allowed) holds.set(body.lock.lock_id, { feature, value: amount });
    return Response.json({ allowed });
  }
  if (path === "/v1/balances.finalize") {
    const lockId = body.lock_id!;
    const hold = holds.get(lockId);
    if (body.action === "confirm") {
      if (!hold || !(body.override_value! <= hold.value)) return down();
      sent.push({ feature: hold.feature, value: body.override_value!, key: request.headers.get("Idempotency-Key")! });
      await confirmation;
      if (!autumn.confirms) return down();
    }
    holds.delete(lockId);
    return Response.json({ success: true });
  }
  if (path === "/v1/track") {
    sent.push({ feature: body.feature_id!, value: body.value!, key: body.idempotency_key! });
    await confirmation;
    return autumn.confirms ? Response.json({ id: "event", code: "event_received" }) : down();
  }
  throw new Error(`no answer for ${path}`);
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("OPENROUTER_API_KEY", "test-placeholder");
  paid = 0;
  busy = 0;
  sent = [];
  billingRequests = [];
  holds.clear();
  customer = { plan: "turbo", usage: 5, extra: 0 };
  autumn = { reads: true, confirms: true };
  confirmation = Promise.resolve();
  meanwhile = async () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host === "openrouter.ai") return await openRouter(pathname);
    if (host === "api.useautumn.com") return await autumnApi(pathname, request);
    throw new Error(`no answer for ${host}`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("zeroRetentionModels", {
      slugs: [MODEL_IDS.Fast, MODEL_IDS.Basic],
      updatedAt: now,
    });
  });
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

/** Each paid reply confirms its hold, then charges just the remainder. */
function expectEachCharged(cost: number) {
  const held = Math.min(0.01, cost);
  const perReply = cost > held ? [held, cost - held] : [cost];
  expect(sent.map(({ value }) => value).sort()).toEqual(Array.from({ length: paid }, () => perReply).flat().sort());
  expect(new Set(sent.map(({ key }) => key)).size).toBe(sent.length);
}

const ledger = (t: T) => t.run((ctx) => ctx.db.query("usageCharges").collect());

/** Run the ledger's retry job with every waiting charge due. */
async function sweep(t: T) {
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query("usageCharges").collect()) {
      await ctx.db.patch(row._id, { nextAttemptAt: Date.now() - 1 });
    }
  });
  await t.action(internal.usageLedger.sweepPendingCharges, {});
}

describe("a reply in a locked chat", () => {
  type Reply = {
    threadId: Id<"threads">;
    promptId: Id<"messages">;
    assistantId: Id<"messages">;
    attemptId?: string;
    who: string;
  };

  /** Send a prompt. `attempts: false` is a tab that sends no attempt ids. */
  async function send(t: T, { model = "Fast", attempts = true, who = BOB.subject } = {}): Promise<Reply> {
    const bob = t.withIdentity({ subject: who });
    const { threadId } = await bob.mutation(api.lockedThreads.createLockedThread, {
      lock: {
        version: 1,
        salt: "c2FsdA",
        iterations: 1,
        passwordWrapped: "aXY.d3JhcA",
        recoveryWrapped: "aXY.d3JhcA",
      },
      lockedTitle: SEALED,
    });
    const { userMessageId, assistantId, attemptId } = await bob.mutation(api.lockedThreads.sendLockedMessage, {
      threadId,
      content: SEALED,
      model,
      thinking: false,
      ...(attempts ? { attempts } : {}),
    });
    return { threadId, promptId: userMessageId, assistantId, attemptId, who };
  }

  /** Have the model write the reply, as the tab does. */
  const ask = (t: T, { threadId, assistantId, attemptId, who }: Reply, model = "Fast") =>
    t.withIdentity({ subject: who }).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId,
        assistantId,
        model,
        thinking: false,
        messages: [{ role: "user", content: "Why is the walk-in warm?" }],
        ...(attemptId ? { attemptId } : {}),
      }),
    });

  /** The lines of a reply, one at a time. */
  function lines(response: Response) {
    const reader = response.body!.getReader();
    return {
      next: async () => JSON.parse(new TextDecoder().decode((await reader.read()).value)) as { t: string },
      closed: async () => (await reader.read()).done,
      hangUp: () => reader.cancel(),
    };
  }

  /** Have the model write the reply, and read all of it. */
  async function write(t: T, reply: Reply, model = "Fast") {
    const response = await ask(t, reply, model);
    const events = (await response.text()).split("\n").filter(Boolean);
    return { status: response.status, events: events.map((line) => JSON.parse(line) as { t: string; message?: string }) };
  }

  const finish = (t: T, { threadId, assistantId, attemptId }: Reply, status: "complete" | "stopped" = "complete") =>
    t.withIdentity(BOB).mutation(api.lockedThreads.finishLockedTurn, {
      threadId,
      assistantId,
      content: SEALED,
      status,
      ...(attemptId ? { attemptId } : {}),
    });

  const chat = (t: T, reply: Reply) =>
    t.run(async (ctx) => ({
      thread: await ctx.db.get(reply.threadId),
      prompt: await ctx.db.get(reply.promptId),
      answer: await ctx.db.get(reply.assistantId),
    }));

  async function retry(t: T, reply: Reply): Promise<Reply> {
    const { thread } = await chat(t, reply);
    const { attemptId } = await t.withIdentity(BOB).mutation(api.lockedThreads.resetLockedTurn, {
      threadId: reply.threadId,
      assistantId: reply.assistantId,
      ...(reply.attemptId ? { attempts: true, transcriptRevision: thread?.transcriptRevision } : {}),
    });
    return { ...reply, attemptId };
  }

  /** Save an edited prompt. `opened` is the chat as it was when its editor opened. */
  async function edit(t: T, reply: Reply, opened?: Awaited<ReturnType<typeof chat>>): Promise<Reply> {
    const { thread, prompt, answer } = opened ?? (await chat(t, reply));
    const { attemptId } = await t.withIdentity(BOB).mutation(api.lockedThreads.editLockedMessage, {
      threadId: reply.threadId,
      messageId: reply.promptId,
      content: SEALED,
      attempts: true,
      transcriptRevision: thread?.transcriptRevision,
      promptUpdatedAt: prompt?.updatedAt,
      replyId: reply.assistantId,
      replyUpdatedAt: answer?.updatedAt,
    });
    return { ...reply, attemptId: attemptId ?? undefined };
  }

  test("is charged once", async () => {
    const t = await setup();
    expect((await write(t, await send(t))).events.map((event) => event.t)).toEqual(["delta", "done"]);
    expect(paid).toBe(1);
    expectEachCharged(REPLY_COST);
  });

  test("a free member can read a locked chat with the gate on and reply with their own key when it is off", async () => {
    const t = await setup();
    customer = { plan: "free", usage: 0, extra: 0 };
    vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
    await t.withIdentity(BOB).action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: "sk-or-" + "test-bob-0001",
    });

    const first = await send(t);
    expect(await write(t, first)).toMatchObject({ status: 200 });
    await finish(t, first);
    vi.stubEnv("FES_GATE_LOCKED_CHATS", "on");
    expect(await t.withIdentity(BOB).query(api.lockedThreads.lockFor, { threadId: first.threadId }))
      .toMatchObject({ lockedTitle: SEALED });
    expect((await chat(t, first)).answer).toMatchObject({ status: "complete", content: SEALED });

    expect(await write(t, await retry(t, first))).toEqual({
      status: 402,
      events: [{ t: "error", message: "A locked chat needs a paid plan. Upgrade to use it." }],
    });
    expect(paid).toBe(1);
    expect(await ledger(t)).toEqual([]);
  });

  const endSeat = (t: T) =>
    t.run(async (ctx) => {
      const seat = await ctx.db.query("memberships").first();
      await ctx.db.patch(seat!._id, { status: "removed" });
    });

  test("two overlapping locked replies hold and settle through the same company", async () => {
    const t = await setup();
    const workspaceId = await t.run(async (ctx) => {
      const workspace = (await ctx.db.query("workspaces").first())!;
      await addBillingSeat(ctx, "ann", workspace._id);
      return workspace._id;
    });
    const a = await send(t);
    const b = await send(t, { who: "ann" });
    const bothStarted = latch();
    meanwhile = async () => {
      if (paid === 2) bothStarted.resolve();
      await bothStarted.promise;
    };

    const results = await Promise.all([write(t, a), write(t, b)]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(paid).toBe(2);
    expectEachCharged(REPLY_COST);
    expect(await ledger(t)).toMatchObject([
      { workspaceId, customerId: `workspace_${workspaceId}`, status: "settled" },
      { workspaceId, customerId: `workspace_${workspaceId}`, status: "settled" },
    ]);
    expect(new Set(billingRequests.map(({ customerId }) => customerId))).toEqual(new Set([`workspace_${workspaceId}`]));
  });

  test("two members cannot both reserve the company’s last cent", async () => {
    const t = await setup();
    await t.run(async (ctx) => {
      const workspace = (await ctx.db.query("workspaces").first())!;
      await addBillingSeat(ctx, "ann", workspace._id);
    });
    customer.usage = 0.01;
    const a = await send(t);
    const b = await send(t, { who: "ann" });
    const providerStarted = latch();
    const finishProvider = latch();
    meanwhile = async () => {
      providerStarted.resolve();
      await finishProvider.promise;
    };
    const first = write(t, a);
    try {
      await providerStarted.promise;
      expect(await write(t, b)).toMatchObject({ status: 402 });
      expect(paid).toBe(1);
    } finally {
      finishProvider.resolve();
    }
    expect((await first).status).toBe(200);
    expect((await ledger(t))).toHaveLength(1);
  });

  test("a seat move after a locked reply starts settles the original company and the next send uses the new company", async () => {
    const t = await setup();
    const reply = await send(t);
    const original = (await chat(t, reply)).answer!.billingWorkspaceId!;
    let moved: Id<"workspaces"> | undefined;
    meanwhile = async () => {
      if (moved) return;
      await endSeat(t);
      moved = await t.run((ctx) => seedBillingWorkspace(ctx, BOB.subject));
    };
    expect((await write(t, reply)).events.at(-1)?.t).toBe("error");
    expect(await ledger(t)).toMatchObject([{ workspaceId: original, customerId: `workspace_${original}`, status: "settled" }]);
    expect(new Set(billingRequests.map(({ customerId }) => customerId))).toEqual(new Set([`workspace_${original}`]));

    const next = await send(t);
    expect((await write(t, next)).status).toBe(200);
    expect(await ledger(t)).toMatchObject([
      { workspaceId: original, status: "settled" },
      { workspaceId: moved, customerId: `workspace_${moved}`, status: "settled" },
    ]);
  });

  test("configured billing without workspace support refuses before any provider request", async () => {
    vi.stubEnv("FES_WORKSPACE_BILLING", "");
    const t = await setup();
    expect(await write(t, await send(t))).toEqual({
      status: 503, events: [{ t: "error", message: WORKSPACE_BILLING_UNAVAILABLE }],
    });
    expect(paid).toBe(0);
    expect(billingRequests).toEqual([]);
    expect(await ledger(t)).toEqual([]);
  });

  test.each([
    ["it finished", "done", async () => {}],
    ["the person's seat ended", "error", endSeat],
    ["another tab had saved it", "settled", (t: T, reply: Reply) => finish(t, reply)],
  ])("is on the books before its last line, and sent to Autumn after it (%s)", async (_, last, event) => {
    const t = await setup();
    const reply = await send(t);
    meanwhile = () => event(t, reply);
    const { next, closed } = lines(await ask(t, reply));
    expect((await next()).t).toBe("delta");

    // The last line is not read yet, so nothing after it has happened.
    await vi.waitFor(async () => {
      expect(await ledger(t)).toMatchObject([{ status: "pending", amount: REPLY_COST }]);
      expect((await chat(t, reply)).answer).toMatchObject({
        usageCost: REPLY_COST,
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
      });
    });
    expect(sent).toEqual([]);

    expect((await next()).t).toBe(last);
    expect(await closed()).toBe(true);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expectEachCharged(REPLY_COST);
  });

  test("is charged at the rate of a running promotion, and still shows what it cost", async () => {
    const t = await setup();
    await t.run((ctx) => ctx.db.insert("adminConfig", { enabled: true, multiplier: 0.5, updatedAt: Date.now() }));
    const reply = await send(t);
    await write(t, reply);
    expect(paid).toBe(1);
    expectEachCharged(REPLY_COST / 2);
    expect((await chat(t, reply)).answer).toMatchObject({ usageCost: REPLY_COST });
  });

  test("is charged when the tab hangs up before its last line", async () => {
    const t = await setup();
    const { next, hangUp } = lines(await ask(t, await send(t)));
    await next();
    await hangUp();
    await vi.waitFor(async () => expect(await ledger(t)).toMatchObject([{ status: "settled" }]));
    expectEachCharged(REPLY_COST);
  });

  test("is charged again each time it is retried", async () => {
    const t = await setup();
    let reply = await send(t);
    await write(t, reply);
    for (let i = 0; i < 2; i += 1) {
      await finish(t, reply);
      reply = await retry(t, reply);
      await write(t, reply);
    }
    expect(paid).toBe(3);
    expectEachCharged(REPLY_COST);
  });

  test("is charged again when the prompt is edited", async () => {
    const t = await setup();
    const reply = await send(t);
    await write(t, reply);
    await finish(t, reply);
    await write(t, await edit(t, reply));
    expect(paid).toBe(2);
    expectEachCharged(REPLY_COST);
  });

  test("can have its prompt edited while its charge settles on extra usage", async () => {
    const t = await setup();
    customer = { plan: "turbo", usage: 0, extra: 5 };
    let confirm = () => {};
    confirmation = new Promise<void>((resolve) => (confirm = resolve));
    const reply = await send(t);
    const { next, closed } = lines(await ask(t, reply));
    while ((await next()).t !== "done");
    await finish(t, reply);
    const opened = await chat(t, reply);

    await new Promise((resolve) => setTimeout(resolve, 5));
    confirm();
    expect(await closed()).toBe(true);
    expect((await chat(t, reply)).answer).toMatchObject({ extraUsageCost: REPLY_COST });
    await write(t, await edit(t, reply, opened));
    expect(paid).toBe(2);
    expectEachCharged(REPLY_COST);
  });

  /** With billing off, a locked chat runs on the person's own key. */
  async function turnBillingOff(t: T) {
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
    await t.withIdentity(BOB).action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: "sk-or-" + "test-bob-0001",
    });
  }

  test.each([
    ["on", true],
    ["off", false],
  ])("can have its prompt edited when the model finishes after Stop, with billing %s", async (_, billed) => {
    const t = await setup();
    if (!billed) await turnBillingOff(t);
    const reply = await send(t);
    let opened = await chat(t, reply);
    meanwhile = async () => {
      await finish(t, reply, "stopped");
      opened = await chat(t, reply);
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await write(t, reply);
    expect((await chat(t, reply)).answer).toMatchObject({
      status: "stopped",
      usageCost: REPLY_COST,
      updatedAt: opened.answer!.updatedAt,
    });

    meanwhile = async () => {};
    expect((await write(t, await edit(t, reply, opened))).events.at(-1)?.t).toBe("done");
    expect(paid).toBe(2);
    if (billed) expectEachCharged(REPLY_COST);
    else expect(sent).toEqual([]);
  });

  test("is charged each time it is written for a tab that sends no attempt ids", async () => {
    const t = await setup();
    const reply = await send(t, { attempts: false });
    expect(reply.attemptId).toBeUndefined();
    await write(t, reply);
    await finish(t, reply);
    await write(t, await retry(t, reply));
    expect(paid).toBe(2);
    expectEachCharged(REPLY_COST);
  });

  test("is charged for every answer the model gives one attempt", async () => {
    const t = await setup();
    const reply = await send(t);
    await Promise.all([write(t, reply), write(t, reply)]);
    await write(t, reply);
    expectEachCharged(REPLY_COST);
  });

  test("is charged once when the provider needed a second try", async () => {
    const t = await setup();
    busy = 1;
    expect((await write(t, await send(t))).events.at(-1)?.t).toBe("done");
    expect({ busy, paid }).toEqual({ busy: 0, paid: 1 });
    expectEachCharged(REPLY_COST);
  }, 30_000);

  test("keeps one charge, under one key, while Autumn has not confirmed it", async () => {
    const t = await setup();
    autumn.confirms = false;
    await write(t, await send(t));
    await sweep(t);
    expect((await ledger(t)).map((row) => row.status)).toEqual(["pending"]);
    autumn.confirms = true;
    await sweep(t);
    await sweep(t);
    expect((await ledger(t)).map((row) => row.status)).toEqual(["settled"]);
    expect(paid).toBe(1);
    expect(sent).toHaveLength(4);
    expect(new Set(sent.slice(0, 3).map(({ key }) => key)).size).toBe(1);
    expect(sent[3]!.key).not.toBe(sent[0]!.key);
  });

  test("and its retry both reach Autumn after an outage", async () => {
    const t = await setup();
    autumn.confirms = false;
    const reply = await send(t);
    await write(t, reply);
    await finish(t, reply);
    await write(t, await retry(t, reply));
    autumn.confirms = true;
    sent = [];
    await sweep(t);
    expect(paid).toBe(2);
    expectEachCharged(REPLY_COST);
  });

  describe("needs usage left to draw on", () => {
    const OUT_OF_USAGE = `${GATE_SENTINEL_PREFIX}${USAGE_GATE.sentinel}`;

    test("so an empty plan sends nothing to the model", async () => {
      const t = await setup();
      customer.usage = 0;
      const reply = await send(t);
      expect(await write(t, reply)).toEqual({ status: 402, events: [{ t: "error", message: OUT_OF_USAGE }] });
      expect((await chat(t, reply)).answer).toMatchObject({ status: "error", content: OUT_OF_USAGE });
      expect({ paid, sent }).toEqual({ paid: 0, sent: [] });
    });

    test.each([0, 5])("fails closed if the balance cannot be read, then charges a retry (balance %s)", async (balance) => {
      const t = await setup();
      customer.usage = balance;
      autumn.reads = false;
      const reply = await send(t);
      expect(await write(t, reply)).toEqual({ status: 503, events: [{ t: "error", message: REPLY_BALANCE_UNAVAILABLE }] });
      expect((await chat(t, reply)).answer).toMatchObject({ status: "error", content: REPLY_BALANCE_UNAVAILABLE });
      expect({ paid, sent }).toEqual({ paid: 0, sent: [] });

      autumn.reads = true;
      customer.usage = 5;
      expect((await write(t, await retry(t, reply))).status).toBe(200);
      expect(paid).toBe(1);
      expectEachCharged(REPLY_COST);
    });

    test("and draws on extra usage once the plan is empty", async () => {
      const t = await setup();
      customer = { plan: "turbo", usage: 0, extra: 5 };
      expect((await write(t, await send(t))).status).toBe(200);
      expect(sent.map(({ feature }) => feature)).toEqual(["extra_usage", "extra_usage"]);
      expectEachCharged(REPLY_COST);
    });

    test("except on Platinum's Fast tier, which draws on nothing", async () => {
      const t = await setup();
      customer = { plan: "platinum", usage: 0, extra: 0 };
      expect((await write(t, await send(t, { model: "Basic" }), "Basic")).status).toBe(200);
      expect({ paid, sent }).toEqual({ paid: 1, sent: [] });
    });
  });
});

describe("a dictation", () => {
  /** A clip of bob's. A kept one is also attached to a message. */
  const clip = (t: T, { kept = false } = {}) =>
    t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["sound"], { type: "audio/webm" }));
      await ctx.db.insert("uploads", {
        storageId,
        userId: "bob",
        claimedAt: Date.now(),
        threadIds: [],
        ...(kept ? { attachedAt: Date.now() } : {}),
      });
      return storageId;
    });

  const transcribe = (t: T, storageId: Id<"_storage">) =>
    t.withIdentity(BOB).action(api.transcription.transcribe, { clip: storageId, mimeType: "audio/webm" });

  test("is charged once", async () => {
    const t = await setup();
    expect(await transcribe(t, await clip(t))).toEqual({ text: "walk-in is warm" });
    expect(paid).toBe(1);
    expectEachCharged(DICTATION_COST);
  });

  test("is charged each time a kept clip is transcribed", async () => {
    const t = await setup();
    const storageId = await clip(t, { kept: true });
    for (let i = 0; i < 3; i += 1) await transcribe(t, storageId);
    expect(paid).toBe(3);
    expectEachCharged(DICTATION_COST);
  });

  test("is charged for every request when one clip is sent several times at once", async () => {
    const t = await setup();
    const storageId = await clip(t);
    await Promise.allSettled([1, 2, 3].map(() => transcribe(t, storageId)));
    expectEachCharged(DICTATION_COST);
  });

  test("keeps one charge, under one key, while Autumn has not confirmed it", async () => {
    const t = await setup();
    autumn.confirms = false;
    await transcribe(t, await clip(t));
    autumn.confirms = true;
    await sweep(t);
    await sweep(t);
    expect((await ledger(t)).map((row) => row.status)).toEqual(["settled"]);
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map(({ key }) => key)).size).toBe(1);
  });
});
