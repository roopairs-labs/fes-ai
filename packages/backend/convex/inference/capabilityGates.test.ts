/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { MockLanguageModelV3 } from "ai/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api, internal } from "../_generated/api";
import { WORKSPACE_BILLING_UNAVAILABLE } from "../billing/workspace";
import schema from "../schema";
import { PAID_PRODUCT_IDS } from "./billing";
import { CAPABILITY_GATE_ENV, readCapabilityGates, type Capability } from "./capabilityGates";
import { runAssistantTurn } from "./stream";

/* Billing being configured takes nothing away by itself: each restriction has
   its own switch, off unless it says "on". Whole turns and summaries run; only
   the billing, model and search hosts are stood in for. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob-0001";
const SHARED_KEY = "sk-or-" + "test-shared";
const ALL_OFF = {
  thinking: false,
  search: false,
  images: false,
  largeModels: false,
  largeUploads: false,
  compaction: false,
  connectedApps: false,
  customServers: false,
  skills: false,
  artifacts: false,
  memory: false,
  lockedChats: false,
};

type ModelRequest = { model: string; messages?: unknown; reasoning?: unknown; tools?: { function: { name: string } }[] };

let paid = false;
let billingDown = false;
let modelRequests: ModelRequest[] = [];
let summaries = 0;
let paints = 0;
let charged: string[] = [];
let memoryCalls: string[] = [];
/** Whether the model asks for a web search before it answers. */
let searches = false;

const close = (capability: Capability) => vi.stubEnv(CAPABILITY_GATE_ENV[capability], "on");

async function billingHost(request: Request): Promise<Response> {
  if (billingDown) {
    return Response.json({ message: "unavailable", code: "unavailable" }, { status: 503 });
  }
  const { pathname } = new URL(request.url);
  const customer = {
    id: "bob",
    products: paid ? [{ id: PAID_PRODUCT_IDS[0], status: "active" }] : [],
    features: { messages: { balance: 5 }, ...(paid ? { usage: { balance: 5 } } : {}) },
  };
  if (pathname === "/v1/check") {
    const check = (await request.json()) as { lock?: unknown };
    return Response.json({ allowed: paid || check.lock !== undefined });
  }
  if (pathname === "/v1/track") {
    charged.push(((await request.json()) as { feature_id: string }).feature_id);
    return Response.json({ id: "event", code: "event_received" });
  }
  if (pathname === "/v1/balances.finalize") return Response.json({ success: true });
  return Response.json(customer);
}

const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

function modelHost(body: ModelRequest & { stream?: boolean }): Response {
  if (body.stream !== true) {
    summaries += 1;
    return Response.json({
      ...chunk,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "A warm walk-in." }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.01 },
    });
  }
  modelRequests.push(body);
  const call = { id: "call_1", type: "function", function: { name: "answerQuestion", arguments: '{"query":"cooler"}' } };
  const asks = searches && modelRequests.length === 1;
  const parts = asks
    ? [
        { ...chunk, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...call }] }, finish_reason: null }] },
        { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]
    : [
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: "Noted." }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const stream = [...parts.map((part) => JSON.stringify(part)), "[DONE]"];
  return new Response(stream.map((data) => `data: ${data}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  paid = false;
  billingDown = false;
  modelRequests = [];
  summaries = 0;
  paints = 0;
  charged = [];
  memoryCalls = [];
  searches = false;
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  vi.stubEnv("EXA_API_KEY", "fixture-only");
  vi.stubEnv("SUPERMEMORY_API_KEY", "");
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname === "api.useautumn.com") return await billingHost(request);
    if (hostname === "api.exa.ai") {
      return Response.json({ answer: "From the fixture", citations: [], costDollars: { total: 0.006 } });
    }
    if (hostname === "api.supermemory.ai") {
      memoryCalls.push(pathname);
      return Response.json({});
    }
    if (pathname === "/api/v1/key") return Response.json({ data: { label: "test" } });
    if (hostname === "openrouter.ai" && pathname === "/api/v1/images") {
      paints++;
      return Response.json({ data: [{ b64_json: btoa("fixture image") }], usage: { cost: 0.01 } });
    }
    if (hostname === "openrouter.ai") return modelHost(JSON.parse(String(init?.body)));
    return new Response("not expected", { status: 400 });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run((ctx) => seedBillingWorkspace(ctx, BOB.subject));
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
const saveOwnKey = (t: T) =>
  t.withIdentity(BOB).action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: BOB_KEY });

type Ask = { model?: string; thinking?: boolean; search?: boolean; content?: string };

/** Bob sends a message and its reply runs to the end. */
async function ask(t: T, { content = "why is the walk-in warm", ...options }: Ask = {}) {
  const { assistantId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
    content,
    options: { model: "Max", thinking: false, search: false, ...options },
  });
  await settle(t);
  return await t.run((ctx) => ctx.db.get(assistantId));
}

const toolNames = () => modelRequests[0]?.tools?.map((tool) => tool.function.name) ?? [];
const gate = (sentinel: string) => ({ status: "error", content: `__AUTUMN_GATE__:${sentinel}` });

describe("reading the switches", () => {
  test("nothing is paid-only until a switch says so", () => {
    expect(readCapabilityGates({})).toEqual(ALL_OFF);
  });

  test.each(Object.keys(CAPABILITY_GATE_ENV) as Capability[])("%s has a switch of its own", (capability) => {
    const gates = readCapabilityGates({ [CAPABILITY_GATE_ENV[capability]]: " ON " });
    expect(gates).toEqual({ ...ALL_OFF, [capability]: true });
  });

  test.each(["", "off", "OFF"])("%j leaves it open without a warning", (value) => {
    expect(readCapabilityGates({ FES_GATE_SEARCH: value }).search).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test.each(["true", "1", "yes", "enabled"])("%j is not a way to say on, and the log says so", (value) => {
    expect(readCapabilityGates({ FES_GATE_SEARCH: value }).search).toBe(false);
    expect(console.warn).toHaveBeenCalledWith("capability_gate_unknown_value", {
      name: "FES_GATE_SEARCH",
    });
  });
});

describe("a free person on their own key, with billing on", () => {
  test("by default gets the larger model, thinking, search and the image tool", async () => {
    const t = await setup();
    await saveOwnKey(t);
    const reply = await ask(t, { thinking: true, search: true });

    expect(reply).toMatchObject({ status: "complete", content: "Noted." });
    expect(modelRequests[0]?.model).toBe("x-ai/grok-4.5");
    expect(modelRequests[0]?.reasoning).toBeDefined();
    expect(toolNames()).toEqual(expect.arrayContaining(["answerQuestion", "generateImage"]));
    expect(charged).toEqual([]);
  });

  test.each([
    ["largeModels", {}, "max"],
    ["thinking", { thinking: true }, "reasoning"],
    ["search", { search: true }, "can_search"],
  ] as const)("is refused before the model once %s is on", async (capability, options, sentinel) => {
    close(capability);
    const t = await setup();
    await saveOwnKey(t);

    expect(await ask(t, options)).toMatchObject(gate(sentinel));
    expect(modelRequests).toEqual([]);
  });

  test("loses only the image tool once images is on", async () => {
    close("images");
    const t = await setup();
    await saveOwnKey(t);

    expect(await ask(t, { thinking: true, search: true })).toMatchObject({ status: "complete" });
    expect(toolNames()).toContain("answerQuestion");
    expect(toolNames()).not.toContain("generateImage");
  });

  test("can create and edit HTML and React artifacts until that switch is on", async () => {
    const t = await setup();
    await saveOwnKey(t);
    expect(await ask(t)).toMatchObject({ status: "complete" });
    expect(toolNames()).toEqual(expect.arrayContaining([
      "createInlineHtml", "createHtmlPage", "createReactArtifact", "editHtml",
    ]));

    vi.stubEnv("FES_GATE_ARTIFACTS", "on");
    modelRequests = [];
    expect(await ask(t)).toMatchObject({ status: "complete" });
    for (const tool of ["createInlineHtml", "createHtmlPage", "createReactArtifact", "editHtml"]) {
      expect(toolNames()).not.toContain(tool);
    }
    expect(toolNames()).toContain("load_skill");
  });

  test("is reminded of their own skills only until the skills switch is on", async () => {
    const t = await setup();
    await saveOwnKey(t);
    await t.run((ctx) => ctx.db.insert("customSkills", {
      userId: BOB.subject, name: "Fixture cooler note", instructions: "Three lines.", enabled: true, createdAt: 1, updatedAt: 1,
    }));
    expect(await ask(t, { content: "a cooler note" })).toMatchObject({ status: "complete" });
    expect(JSON.stringify(modelRequests[0]!.messages)).toContain("<my_skills>");

    close("skills");
    modelRequests = [];
    expect(await ask(t, { content: "a cooler note" })).toMatchObject({ status: "complete" });
    expect(JSON.stringify(modelRequests[0]!.messages)).not.toMatch(/my_skills|Fixture cooler note/);
  });

  test("says nothing of skills it left out once the skills switch is on", async () => {
    const t = await setup();
    await saveOwnKey(t);
    await t.run((ctx) => ctx.db.insert("customSkills", {
      userId: BOB.subject, name: "Fixture cooler note", instructions: "Three lines.", enabled: true, createdAt: 1, updatedAt: 1,
    }));
    const trouble = { content: "walk-in is at 48, write a cooler note" };
    expect((await ask(t, trouble))?.content).toContain("I didn't use your skill Fixture cooler note");

    close("skills");
    expect((await ask(t, trouble))?.content).not.toContain("Fixture cooler note");
  });

  test.each([
    ["connectedApps", "Fixture wiring app", "Fixture parts server"],
    ["customServers", "Fixture parts server", "Fixture wiring app"],
    ["skills", "Fixture maintenance checklist", "Fixture wiring app"],
  ] as const)("%s removes only its own capability from the model", async (capability, removed, kept) => {
    const t = await setup();
    await saveOwnKey(t);
    await t.run(async (ctx) => {
      const at = { createdAt: 1, updatedAt: 1 };
      const integrationId = await ctx.db.insert("integrations", {
        userId: "author", name: "Fixture wiring app", enabled: true, status: "approved", ...at,
        mcpUrl: "https://wiring.example.test/mcp",
      });
      await ctx.db.insert("mcpServers", {
        userId: BOB.subject, name: "Fixture wiring app", url: "https://wiring.example.test/mcp",
        enabled: true, integrationId, ...at,
      });
      await ctx.db.insert("mcpServers", {
        userId: BOB.subject, name: "Fixture parts server", url: "https://parts.example.test/mcp",
        enabled: true, ...at,
      });
      const skillId = await ctx.db.insert("skills", {
        userId: "author", name: "Fixture maintenance checklist", instructions: "Give a short checklist.",
        enabled: true, status: "approved", ...at,
      });
      await ctx.db.insert("skillInstalls", { userId: BOB.subject, skillId, enabled: true, ...at });
    });

    // A message about trouble would leave their skills out (ownSkillsHold.ts).
    const normal = { content: "what's on the checklist today" };
    expect(await ask(t, normal)).toMatchObject({ status: "complete" });
    expect(JSON.stringify(modelRequests[0]?.messages)).toContain(removed);
    close(capability);
    modelRequests = [];
    expect(await ask(t, normal)).toMatchObject({ status: "complete" });
    const prompt = JSON.stringify(modelRequests[0]?.messages);
    expect(prompt).not.toContain(removed);
    expect(prompt).toContain(kept);
  });

  test.each([
    ["connectedApps", "Fixture catalog connection", "Fixture edited install"],
    ["customServers", "Fixture edited install", "Fixture catalog connection"],
  ] as const)("%s follows the saved endpoint, not spelling or an old install link", async (capability, removed, kept) => {
    const t = await setup();
    await saveOwnKey(t);
    await t.run(async (ctx) => {
      const at = { createdAt: 1, updatedAt: 1 };
      const integrationId = await ctx.db.insert("integrations", {
        userId: "author", name: "Fixture store listing", enabled: true, status: "approved", ...at,
        mcpUrl: "https://wiring.example.test/mcp",
      });
      await ctx.db.insert("mcpServers", {
        userId: BOB.subject, name: "Fixture catalog connection", url: "https://MCP.maintainx.com/mcp/?region=test",
        enabled: true, ...at,
      });
      await ctx.db.insert("mcpServers", {
        userId: BOB.subject, name: "Fixture edited install", url: "https://parts.example.test/mcp",
        enabled: true, integrationId, ...at,
      });
    });

    expect(await ask(t)).toMatchObject({ status: "complete" });
    const openPrompt = JSON.stringify(modelRequests[0]?.messages);
    expect(openPrompt).toContain(removed);
    expect(openPrompt).toContain(kept);
    close(capability);
    modelRequests = [];
    expect(await ask(t)).toMatchObject({ status: "complete" });
    const prompt = JSON.stringify(modelRequests[0]?.messages);
    expect(prompt).not.toContain(removed);
    expect(prompt).toContain(kept);
  });

  test("memory still reaches its configured service by default, but not with its paid gate on", async () => {
    vi.stubEnv("SUPERMEMORY_API_KEY", "fixture-only");
    const t = await setup();
    await saveOwnKey(t);
    expect(await ask(t)).toMatchObject({ status: "complete" });
    expect(memoryCalls).toContain("/v4/profile");

    close("memory");
    memoryCalls = [];
    expect(await ask(t)).toMatchObject({ status: "complete" });
    expect(memoryCalls).toEqual([]);
  });

  test("can pick the Image tier by default, and not once images is on", async () => {
    const t = await setup();
    await saveOwnKey(t);
    expect(await ask(t, { model: "Image" })).toMatchObject({ status: "complete" });
    expect(paints).toBe(1);

    close("images");
    expect(await ask(t, { model: "Image" })).toMatchObject(gate("image"));
    expect(paints).toBe(1);
  });

  test("keeps every switched-on capability with a paid plan", async () => {
    for (const capability of Object.keys(CAPABILITY_GATE_ENV) as Capability[]) close(capability);
    paid = true;
    const t = await setup();
    await saveOwnKey(t);

    expect(await ask(t, { thinking: true, search: true })).toMatchObject({ status: "complete" });
    expect(toolNames()).toEqual(expect.arrayContaining(["answerQuestion", "generateImage"]));
  });

  test("is still refused by a switch that is on when billing can't be reached", async () => {
    close("search");
    billingDown = true;
    const t = await setup();
    await saveOwnKey(t);

    expect(await ask(t, { search: true })).toMatchObject(gate("can_search"));
    expect(modelRequests).toEqual([]);
  });
});

describe("a free person on the shared key, with every switch off", () => {
  test("can search, and is still on the free tier's model, thinking and tools", async () => {
    const t = await setup();
    const reply = await ask(t, { thinking: true, search: true });

    expect(reply).toMatchObject({ status: "complete" });
    expect(modelRequests[0]?.model).toBe("openai/gpt-5.4-nano");
    expect(toolNames()).toContain("answerQuestion");
    expect(toolNames()).not.toContain("generateImage");
  });

  test.each([
    ["is not charged for a search", false, []],
    ["is charged for a search with a plan", true, ["search"]],
  ])("%s", async (_case, hasPlan, features) => {
    paid = hasPlan;
    searches = true;
    const t = await setup();

    expect(await ask(t, { search: true })).toMatchObject({ status: "complete" });
    const rows = await t.run((ctx) => ctx.db.query("usageCharges").collect());
    expect(rows.filter((row) => row.source === "web_search").map((row) => row.feature)).toEqual(features);
  });

  test("still runs out of free messages", async () => {
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "1");
    const t = await setup();
    expect(await ask(t)).toMatchObject({ status: "complete" });
    expect(await ask(t)).toMatchObject({ status: "error", content: "__FREE_CAP__:user" });
    expect(modelRequests).toHaveLength(1);
  });

  test("still gets no reply when the balance can't be read", async () => {
    billingDown = true;
    const t = await setup();

    expect(await ask(t)).toMatchObject({ status: "error" });
    expect(modelRequests).toEqual([]);
  });
});

test("configured billing without workspace support refuses before a normal reply or title spends", async () => {
  vi.stubEnv("FES_WORKSPACE_BILLING", undefined);
  const t = await setup();
  expect(await ask(t)).toMatchObject({ status: "error", content: WORKSPACE_BILLING_UNAVAILABLE });
  expect(modelRequests).toEqual([]);
  expect(summaries).toBe(0);
});

test("an own AI plan turn gets no shared-key image tool without a paid plan", async () => {
  vi.stubEnv("EXA_API_KEY", "");
  let offered: string[] = [];
  const t = await setup();
  const { streamId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
    content: "draw the walk-in",
    options: { model: "Max", thinking: false, search: false },
  });
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.name === "replyJobs:runAssistantTurn") await ctx.scheduler.cancel(job._id);
    }
  });
  const buildPlanModel = () =>
    new MockLanguageModelV3({
      doStream: async ({ tools }) => {
        offered = tools?.map((tool) => tool.name) ?? [];
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "answer" });
              controller.enqueue({ type: "text-delta", id: "answer", delta: "Noted." });
              controller.enqueue({ type: "text-end", id: "answer" });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
                  outputTokens: { total: 1, text: 1, reasoning: undefined },
                },
              });
              controller.close();
            },
          }),
        };
      },
    });
  await t.action((ctx) =>
    runAssistantTurn(ctx, { streamId: streamId!, userId: "bob" }, { route: { kind: "plan", provider: "chatgpt" }, buildPlanModel }),
  );

  expect(offered).not.toEqual([]);
  expect(offered).not.toContain("generateImage");
});

describe("summaries with billing on", () => {
  async function chat(t: T, length = 40) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Walk-in cooler",
        titleStatus: "ready",
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "user",
        content: "warm ".repeat(length / 5),
        createdAt: 1,
        updatedAt: 1,
      });
      return threadId;
    });
  }
  const thread = (t: T, threadId: Awaited<ReturnType<typeof chat>>) => t.run((ctx) => ctx.db.get(threadId));
  const compact = (t: T, threadId: Awaited<ReturnType<typeof chat>>) =>
    t.withIdentity(BOB).action(api.compaction.compactThread, { threadId });
  const runStaleJob = async (t: T, threadId: Awaited<ReturnType<typeof chat>>) => {
    const billingWorkspaceId = await t.run(async (ctx) => {
      await ctx.db.patch(threadId, { compactionStatus: "compacting" });
      return (await ctx.db.query("workspaces").unique())!._id;
    });
    await t.action(internal.compaction.runCompaction, { threadId, customerId: BOB.subject, billingWorkspaceId });
  };
  const charges = (t: T) => t.run((ctx) => ctx.db.query("usageCharges").collect());

  test("by default a free person can compact, and nobody is charged", async () => {
    const t = await setup();
    const threadId = await chat(t);

    expect(await compact(t, threadId)).toEqual({ started: true });
    await settle(t);
    expect(summaries).toBe(1);
    expect((await thread(t, threadId))?.compactionStatus).not.toBe("compacting");
    expect(await charges(t)).toEqual([]);
    expect(charged).toEqual([]);
  });

  test("once compaction is on, a free person can't", async () => {
    close("compaction");
    const t = await setup();
    const threadId = await chat(t);

    await expect(compact(t, threadId)).rejects.toThrow("Compaction is on paid plans.");
    await runStaleJob(t, threadId);
    expect(summaries).toBe(0);
  });

  test("a free person past today's shared-key summaries is told so", async () => {
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "0");
    const t = await setup();
    const threadId = await chat(t);

    await expect(compact(t, threadId)).rejects.toThrow("You can compact more chats tomorrow.");
    expect((await thread(t, threadId))?.compactionStatus).not.toBe("compacting");
  });

  test("an unreadable plan is not taken for a free one", async () => {
    billingDown = true;
    const t = await setup();
    const threadId = await chat(t);

    await expect(compact(t, threadId)).rejects.toThrow("We couldn’t confirm your plan.");
    await runStaleJob(t, threadId);
    expect(summaries).toBe(0);
  });

  test.each([
    ["off", 1],
    ["on", 0],
  ])("with the switch %s, a long free chat is summarized %i times after its reply", async (value, times) => {
    vi.stubEnv("FES_GATE_COMPACTION", value);
    const t = await setup();
    const threadId = await chat(t, 500_000);
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
      threadId,
      content: "and now?",
      options: { model: "Max", thinking: false, search: false },
    });
    await settle(t);

    expect(modelRequests).toHaveLength(1);
    expect(summaries).toBe(times);
  });
});
