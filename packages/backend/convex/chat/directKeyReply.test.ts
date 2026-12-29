/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { inspect } from "node:util";

import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { setOwnConnections, workspace } from "../aiPlans/controls.fixtures";
import { workspaceBillingTarget } from "../billing/workspace";
import { DIRECT, KEYS, keysOf, stubKeyEnv, type Direct } from "../modelKeys/ownKeys.fixtures";
import schema from "../schema";

/* A reply on the OpenAI or Anthropic key someone saved. The model they pick
   decides who is asked and who is billed, and a reply never moves from their
   key to ours by itself. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const SHARED_KEY = "sk-or-" + "test-shared";
const ANSWER = "Check the condenser fan.";
const FROM_US = "Answered through OpenRouter.";
const MODELS: Record<Direct, string> = { openai: "openai/gpt-5.4", anthropic: "anthropic/claude-opus-4.6" };
const HOSTS: Record<Direct, string> = { openai: "api.openai.com", anthropic: "api.anthropic.com" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const events = (all: Record<string, unknown>[]) =>
  new Response(all.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const CALC = { name: "calculate", input: JSON.stringify({ expression: "38 + 4" }) };

const SAYS: Record<Direct, { text: () => Response; calculate: () => Response; breaks: () => Response }> = {
  openai: {
    text: () => openAiStream({ type: "message", id: "item", role: "assistant", status: "completed", content: [] }, [
      { type: "response.output_text.delta", item_id: "item", output_index: 0, content_index: 0, delta: ANSWER },
    ]),
    calculate: () => openAiStream({
      type: "function_call", id: "item", call_id: "call_1", name: CALC.name, arguments: CALC.input, status: "completed",
    }),
    breaks: () => events([
      { type: "response.created", response: { id: "resp_1", created_at: 1, model: "m" } },
      { type: "error", sequence_number: 1, error: { type: "server_error", code: "server_error", message: ODD_WORDS, param: null } },
    ]),
  },
  anthropic: {
    text: () => anthropicStream({ type: "text", text: "" }, { type: "text_delta", text: ANSWER }, "end_turn"),
    calculate: () => anthropicStream(
      { type: "tool_use", id: "call_1", name: CALC.name, input: {} },
      { type: "input_json_delta", partial_json: CALC.input },
      "tool_use",
    ),
    breaks: () => events([{ type: "error", error: { type: "api_error", message: ODD_WORDS } }]),
  },
};

function openAiStream(item: Record<string, unknown>, deltas: Record<string, unknown>[] = []) {
  const response = { id: "resp_1", created_at: 1, model: "m", status: "completed" };
  return events([
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
    ...deltas,
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, usage: { input_tokens: 20, output_tokens: 10 } } },
  ]);
}

function anthropicStream(block: Record<string, unknown>, delta: Record<string, unknown>, stopReason: string) {
  return events([
    {
      type: "message_start",
      message: {
        id: "msg_1", type: "message", role: "assistant", model: "m", content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ]);
}

function openRouterStream() {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: FROM_US }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.001 } },
  ];
  return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

const ODD_WORDS = "fixture-only provider words";

type Customer = { plan: string; usage: number; messages: number };
const NOTHING_LEFT: Customer = { plan: "free", usage: 0, messages: 0 };

const customerWith = (id: string, { plan, usage, messages }: Customer) => ({
  id,
  products: [{ id: plan, status: "active" }],
  features: {
    usage: { type: "metered", balance: usage },
    extra_usage: { type: "metered", balance: 0 },
    messages: { type: "metered", balance: messages, included_usage: 20, usage: 20 - messages },
  },
});

type Chat = { host: string; key: string; body: string };

/** Both providers and OpenRouter. Listing models says whether a key works, and
 *  `answer` serves the reply, or `onOurs` happens before OpenRouter does.
 *  Returns the replies asked for. */
function providers(
  answer: (request: { provider: Direct; nth: number }) => Response | Promise<Response>,
  onOurs = async () => {},
) {
  const chats: Chat[] = [];
  const state = { listing: 200, customer: NOTHING_LEFT };
  /** What was asked of billing beyond reading what someone has. */
  const billed: string[] = [];
  const balanceReads: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { host, pathname } = new URL(String(input));
    const headers = new Headers(init?.headers);
    const key = headers.get("x-api-key") ?? (headers.get("authorization") ?? "").replace("Bearer ", "");
    const body = String(init?.body ?? "");
    if (host === "api.useautumn.com") return answerBilling(pathname, body);
    const provider = DIRECT.find((name) => HOSTS[name] === host);
    if (provider && pathname === "/v1/models") {
      return Response.json(state.listing === 200 ? { data: [] } : { error: { message: "No." } }, { status: state.listing });
    }
    if (pathname === "/api/v1/key") return Response.json({ data: { label: "a-key" } });
    // Titles and other side jobs are not what these tests watch.
    if (!provider && !body.includes('"stream":true')) return Response.json({ error: { message: "No." } }, { status: 400 });
    chats.push({ host, key, body });
    if (provider) return answer({ provider, nth: chats.length });
    await onOurs();
    return openRouterStream();
  });
  function answerBilling(pathname: string, body: string) {
    if (pathname.startsWith("/v1/customers/")) {
      const id = decodeURIComponent(pathname.slice("/v1/customers/".length));
      balanceReads.push(id);
      return Response.json(customerWith(id, state.customer));
    }
    const { product_id, lock } = JSON.parse(body || "{}") as { product_id?: string; lock?: unknown };
    if (pathname === "/v1/check" && !lock) return Response.json({ allowed: product_id === state.customer.plan });
    billed.push(pathname);
    return Response.json({ allowed: state.customer.usage > 0, success: true, id: "event", code: "event_received" });
  }
  return { chats, state, billed, balanceReads };
}

const addModel = (t: T, slug: string) =>
  t.run((ctx) =>
    ctx.db.insert("models", {
      slug, displayName: slug, company: "Maker", modelName: slug, enabled: true, createdAt: 0, updatedAt: 0,
      capabilities: { reasoning: true, tools: true, vision: true, files: true, audio: false, imageOutput: false, contextLength: 200_000 },
    }),
  );

const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

async function ask(t: T, model: string) {
  const { assistantId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    options: { model, thinking: false, search: false },
  });
  await settle(t);
  return await t.run((ctx) => ctx.db.get(assistantId as Id<"messages">));
}

async function withKey(provider: Direct, answer: Parameters<typeof providers>[0]) {
  const t = setup();
  const world = providers(answer);
  await addModel(t, MODELS[provider]);
  await keysOf(t, "bob", provider).save();
  return { t, ...world };
}

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubKeyEnv();
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(DIRECT)("a model from %s, with a saved key", (provider) => {
  test("is asked there, on that key, and costs nothing here", async () => {
    const { t, chats } = await withKey(provider, () => SAYS[provider].text());
    const reply = await ask(t, MODELS[provider]);

    expect(reply).toMatchObject({ status: "complete", content: ANSWER });
    expect(chats.map(({ host, key }) => ({ host, key }))).toEqual([{ host: HOSTS[provider], key: KEYS[provider] }]);
    expect(reply?.usageCost ?? 0).toBe(0);
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("runs our tools", async () => {
    const { t, chats } = await withKey(provider, ({ nth }) =>
      nth === 1 ? SAYS[provider].calculate() : SAYS[provider].text(),
    );
    const reply = await ask(t, MODELS[provider]);

    expect(reply).toMatchObject({ status: "complete", content: ANSWER });
    expect(reply?.phases).toEqual([expect.objectContaining({ kind: "calc", result: "42" })]);
    expect(chats).toHaveLength(2);
    expect(chats[1]!.body).toContain("42");
  });

  test.each<[string, Customer]>([
    ["someone with nothing left", NOTHING_LEFT],
    ["someone on a paid plan", { plan: "turbo", usage: 5, messages: 0 }],
  ])("with billing on, %s pays us nothing", async (_, customer) => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    vi.stubEnv("FES_WORKSPACE_BILLING", "on");
    const { t, chats, state, billed, balanceReads } = await withKey(provider, ({ nth }) =>
      nth === 1 ? SAYS[provider].calculate() : SAYS[provider].text(),
    );
    const workspace = await t.run((ctx) => seedBillingWorkspace(ctx, BOB.subject));
    state.customer = customer;
    const reply = await ask(t, MODELS[provider]);

    expect(reply).toMatchObject({ status: "complete", content: ANSWER });
    expect(chats.map(({ host }) => host)).toEqual([HOSTS[provider], HOSTS[provider]]);
    expect(billed).toEqual([]);
    expect(balanceReads).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);

    // The same message on our key does go through billing.
    await ask(t, "Fast");
    expect(balanceReads.length).toBeGreaterThan(0);
    expect(new Set(balanceReads)).toEqual(new Set([workspaceBillingTarget(workspace).customerId]));
    if (customer.usage > 0) expect(billed).not.toEqual([]);
    else expect(chats).toHaveLength(2);
  });

  test("a key turned down partway asks for a new one, and nothing else answers", async () => {
    const world = await withKey(provider, () => {
      world.state.listing = 401;
      return Response.json({ error: { type: "authentication_error", message: "No." } }, { status: 401 });
    });
    const prompt = { status: "error", content: `__MODEL_KEY__:key_invalid:${provider}` };
    expect(await ask(world.t, MODELS[provider])).toMatchObject(prompt);
    expect((await keysOf(world.t, "bob", provider).settings())?.key).toMatchObject({ status: "invalid" });

    // The next message doesn't quietly move to our key either.
    expect(await ask(world.t, MODELS[provider])).toMatchObject(prompt);
    expect(world.chats).toHaveLength(1);
  });

  test("an account with no money left says so, and the key stays", async () => {
    const { t, chats } = await withKey(provider, () =>
      provider === "openai"
        ? Response.json({ error: { type: "insufficient_quota", code: "credit_balance_exhausted", message: "No." } }, { status: 429 })
        : Response.json({ type: "error", error: { type: "billing_error", message: "No." } }, { status: 402 }),
    );
    const reply = await ask(t, MODELS[provider]);

    expect(reply?.status).toBe("error");
    expect(reply?.content).toContain("out of credit");
    expect((await keysOf(t, "bob", provider).settings())?.key).toMatchObject({ status: "valid" });
    expect(chats.every(({ host }) => host === HOSTS[provider])).toBe(true);
  });

  test.each([
    ["another refusal", () => Response.json({ error: { type: "invalid_request_error", message: ODD_WORDS } }, { status: 400 }), "couldn't answer this request"],
    ["no permission", () => Response.json({ error: { type: "permission_error", message: ODD_WORDS } }, { status: 403 }), "won't let your key use this model"],
    ["words where the wait should be", () => Response.json({ error: { type: "invalid_request_error" } }, { status: 400, headers: { "retry-after": ODD_WORDS, "retry-after-ms": ODD_WORDS } }), "couldn't answer this request"],
    ["the provider being down", () => Response.json({ error: { type: "server_error", message: ODD_WORDS } }, { status: 500 }), "couldn't answer this request"],
    ["a reply that fails partway", () => SAYS[provider].breaks(), "couldn't answer this request"],
    ["something unreadable", () => new Response(`data: {"odd": "${ODD_WORDS}"\n\n`, { headers: { "content-type": "text/event-stream" } }), "couldn't answer this request"],
  ] as const)("the provider's own words stay out of the chat, the logs and the job (%s)", async (_, answer, said) => {
    const logged: unknown[] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...all) => void logged.push(...all));
    }
    const { t } = await withKey(provider, answer);
    const reply = await ask(t, MODELS[provider]);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());

    expect(reply).toMatchObject({ status: "error", content: expect.stringContaining(said) });
    expect(inspect([logged, jobs, reply], { depth: 12 })).not.toContain(ODD_WORDS);
  });

  test("anything else still goes through OpenRouter", async () => {
    const { t, chats } = await withKey(provider, () => SAYS[provider].text());
    expect(await ask(t, "Auto")).toMatchObject({ status: "complete", content: FROM_US });

    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await ask(t, MODELS[provider])).toMatchObject({ status: "complete", content: FROM_US });

    vi.stubEnv("FES_OWN_KEYS", "openai,anthropic");
    await keysOf(t, "bob", provider).remove();
    expect(await ask(t, MODELS[provider])).toMatchObject({ status: "complete", content: FROM_US });
    expect(chats.map(({ key }) => key)).toEqual([SHARED_KEY, SHARED_KEY, SHARED_KEY]);
  });

  test("a message that waited while its key was removed says so, and nobody else is asked", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    const options = { model: MODELS[provider], thinking: false, search: false };
    let threadId: Id<"threads">;
    const { t, chats, billed } = await withKey(provider, async () => {
      if (chats.length === 1) {
        await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "and the freezer", options });
        await keysOf(t, "bob", provider).remove();
      }
      return SAYS[provider].text();
    });
    ({ threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "hi", options }));
    await settle(t);

    const replies = (await t.run((ctx) => ctx.db.query("messages").collect())).filter(({ role }) => role === "assistant");
    expect(replies).toMatchObject([
      { status: "complete", content: ANSWER },
      { status: "error", content: `__MODEL_KEY__:key_gone:${provider}` },
    ]);
    expect(chats.map(({ host }) => host)).toEqual([HOSTS[provider]]);
    expect(billed).toEqual([]);
  });

  test("a message that waited while a key was saved stays on ours, also when it's tried again", async () => {
    const options = { model: MODELS[provider], thinking: false, search: false };
    const t = setup();
    await addModel(t, MODELS[provider]);
    let threadId: Id<"threads">;
    const { chats } = providers(() => SAYS[provider].text(), async () => {
      if (chats.length > 1) return;
      await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "and the freezer", options });
      await keysOf(t, "bob", provider).save();
    });
    ({ threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "hi", options }));
    await settle(t);
    expect(chats.map(({ key }) => key)).toEqual([SHARED_KEY, SHARED_KEY]);

    const replies = (await t.run((ctx) => ctx.db.query("messages").collect())).filter(({ role }) => role === "assistant");
    expect(replies.map(({ content }) => content)).toEqual([FROM_US, FROM_US]);
    await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, { threadId, messageId: replies[1]!._id });
    await settle(t);
    const [, waited] = (await t.run((ctx) => ctx.db.query("messages").collect())).filter(({ role }) => role === "user");
    await t.withIdentity(BOB).mutation(api.messages.prepareAssistantRetryFromUser, { threadId, userMessageId: waited!._id });
    await settle(t);
    expect(await ask(t, MODELS[provider])).toMatchObject({ content: ANSWER });
    expect(chats.slice(2).map(({ key }) => key)).toEqual([SHARED_KEY, SHARED_KEY, KEYS[provider]]);
  });

  test("trying a reply again stays with the key until they press Use FES AI", async () => {
    const { t, chats } = await withKey(provider, () => SAYS[provider].text());
    const sent = await ask(t, MODELS[provider]);
    const again = async (onDefaultModel?: "Auto") => {
      await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
        threadId: sent!.threadId, messageId: sent!._id, onDefaultModel,
      });
      await settle(t);
      return await t.run((ctx) => ctx.db.get(sent!._id));
    };
    const gone = { status: "error", content: `__MODEL_KEY__:key_gone:${provider}` };

    await keysOf(t, "bob", provider).remove();
    expect(await again()).toMatchObject(gone);
    await keysOf(t, "bob", provider).save();
    expect(await again()).toMatchObject({ status: "complete", content: ANSWER });
    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await again()).toMatchObject(gone);
    expect(chats.map(({ host }) => host)).toEqual([HOSTS[provider], HOSTS[provider]]);

    expect(await again("Auto")).toMatchObject({ status: "complete", content: FROM_US });
    expect(await again()).toMatchObject({ status: "complete", content: FROM_US });
  });
});

const TURNED_OFF = [
  {
    how: "paused",
    problem: "key_paused",
    prepare: async () => {},
    usable: async (t: T, on: boolean) => {
      await t.withIdentity(BOB).mutation(api.modelKeys.manage.setPaused, { provider: "openai", paused: !on });
    },
  },
  {
    how: "turned off by the workspace",
    problem: "key_workspace_off",
    prepare: async (t: T) => {
      await workspace(t, { olive: "owner", bob: "member" });
    },
    usable: async (t: T, on: boolean) => {
      await setOwnConnections(t, "olive", on);
    },
  },
];

describe.each(TURNED_OFF)("a saved key that's $how", ({ problem, prepare, usable }) => {
  const options = { model: MODELS.openai, thinking: false, search: false };
  const held = { status: "error", content: `__MODEL_KEY__:${problem}:openai` };
  const rows = async (t: T, role: "user" | "assistant") =>
    (await t.run((ctx) => ctx.db.query("messages").collect())).filter((message) => message.role === role);

  /** A chat on Bob's OpenAI model. `during` happens once, while the first reply
   *  is being asked for. */
  async function chatOnKey(during: (t: T, threadId: Id<"threads">) => Promise<void> = async () => {}) {
    const t = setup();
    await prepare(t);
    await addModel(t, MODELS.openai);
    let threadId: Id<"threads"> | undefined;
    let happened = false;
    const meanwhile = async () => {
      if (happened || !threadId) return;
      happened = true;
      await during(t, threadId);
    };
    const world = providers(async () => {
      await meanwhile();
      return SAYS.openai.text();
    }, meanwhile);
    await keysOf(t, "bob", "openai").save();
    const send = async () => {
      ({ threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
        threadId, content: "why is the walk-in warm", options,
      }));
      await settle(t);
    };
    return { t, send, ...world };
  }

  const queue = (t: T, threadId: Id<"threads">) =>
    t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "and the freezer", options });

  async function tryAgain(t: T, nth: number) {
    const reply = (await rows(t, "assistant"))[nth]!;
    await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
      threadId: reply.threadId, messageId: reply._id,
    });
    await settle(t);
    return await t.run((ctx) => ctx.db.get(reply._id));
  }

  test("a message that was waiting says so, and nothing else answers it", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    const { t, send, chats, billed } = await chatOnKey(async (t, threadId) => {
      await queue(t, threadId);
      await usable(t, false);
    });
    await send();

    expect(await rows(t, "assistant")).toMatchObject([{ status: "complete", content: ANSWER }, held]);
    expect(chats.map(({ host }) => host)).toEqual([HOSTS.openai]);
    expect(billed).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("Try again says so too, and works once the key can be used", async () => {
    const { t, send, chats } = await chatOnKey();
    await send();
    await usable(t, false);
    expect(await tryAgain(t, 0)).toMatchObject(held);

    const [asked] = await rows(t, "user");
    await t.withIdentity(BOB).mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: asked!.threadId, userMessageId: asked!._id,
    });
    await settle(t);
    expect((await rows(t, "assistant")).at(-1)).toMatchObject(held);

    await usable(t, true);
    expect(await tryAgain(t, 0)).toMatchObject({ status: "complete", content: ANSWER });
    expect(chats.map(({ host }) => host)).toEqual([HOSTS.openai, HOSTS.openai]);
  });

  test("a message sent meanwhile stays on ours afterwards, and a new one uses the key", async () => {
    const { t, send, chats } = await chatOnKey(async (t, threadId) => {
      await queue(t, threadId);
      await usable(t, true);
    });
    await usable(t, false);
    await send();
    expect((await rows(t, "assistant")).map(({ content, ownKey }) => ({ content, ownKey }))).toEqual([
      { content: FROM_US, ownKey: null },
      { content: FROM_US, ownKey: null },
    ]);

    expect(await tryAgain(t, 0)).toMatchObject({ content: FROM_US });
    await send();
    expect((await rows(t, "assistant")).at(-1)).toMatchObject({ content: ANSWER, ownKey: "openai" });
    expect(chats.map(({ key }) => key)).toEqual([SHARED_KEY, SHARED_KEY, SHARED_KEY, KEYS.openai]);
  });
});

describe("an OpenRouter key turned off or lost after a message was sent on it", () => {
  const options = { model: "Auto", thinking: false, search: false };

  async function chatOnOpenRouterKey(during: (t: T, threadId: Id<"threads">) => Promise<void> = async () => {}) {
    const t = setup();
    let threadId: Id<"threads"> | undefined;
    let happened = false;
    const world = providers(() => SAYS.openai.text(), async () => {
      if (happened || !threadId) return;
      happened = true;
      await during(t, threadId);
    });
    await keysOf(t, "bob", "openrouter").save();
    const send = async () => {
      ({ threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
        threadId, content: "why is the walk-in warm", options,
      }));
      await settle(t);
    };
    const replies = () => t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter(({ role }) => role === "assistant"),
    );
    const pause = (paused: boolean) =>
      t.withIdentity(BOB).mutation(api.modelKeys.manage.setPaused, { provider: "openrouter", paused });
    const again = async (model?: "Auto" | "Fast") => {
      const [reply] = await replies();
      await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
        threadId: reply!.threadId, messageId: reply!._id, ...(model ? { onDefaultModel: model } : {}),
      });
      await settle(t);
      return (await replies())[0];
    };
    return { t, send, replies, pause, again, ...world };
  }
  const held = { status: "error", content: "__MODEL_KEY__:key_paused", ownKey: "openrouter" };

  test("a waiting message says so instead of running on ours", async () => {
    const chat = await chatOnOpenRouterKey(async (t, threadId) => {
      await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "and the freezer", options });
      await chat.pause(true);
    });
    await chat.send();
    expect((await chat.replies()).at(-1)).toMatchObject(held);
    expect(chat.chats.map(({ key }) => key)).not.toContain(SHARED_KEY);
    expect(await chat.t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("Try again says so until they resume it or choose FES AI", async () => {
    const chat = await chatOnOpenRouterKey();
    await chat.send();
    await chat.pause(true);
    expect(await chat.again()).toMatchObject(held);
    await chat.pause(false);
    expect(await chat.again()).toMatchObject({ status: "complete", content: FROM_US });
    await chat.pause(true);
    expect(await chat.again()).toMatchObject(held);
    expect(await chat.again("Auto")).toMatchObject({ status: "complete", content: FROM_US });
    expect(chat.chats.map(({ key }) => key)).toEqual([KEYS.openrouter, KEYS.openrouter, SHARED_KEY]);
  });

  test.each<[string, (t: T) => Promise<unknown>]>([
    ["removed", (t) => keysOf(t, "bob", "openrouter").remove()],
    ["refused", (t) => t.run(async (ctx) => {
      const [key] = await ctx.db.query("userModelKeys").collect();
      await ctx.db.patch(key!._id, { status: "invalid", verifiedAt: Date.now() });
    })],
  ])("a key %s before the reply starts stops it, and nobody else pays", async (_, lose) => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    const chat = await chatOnOpenRouterKey();
    await chat.t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "why is the walk-in warm", options });
    await lose(chat.t);
    await settle(chat.t);
    const gone = { status: "error", content: "__MODEL_KEY__:key_gone", ownKey: "openrouter" };
    expect((await chat.replies())[0]).toMatchObject(gone);
    expect(await chat.again()).toMatchObject(gone);
    expect(chat.chats).toEqual([]);
    expect(chat.billed).toEqual([]);
    expect(await chat.t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });

  test("records nothing where keys can't be paused", async () => {
    vi.stubEnv("FES_OWN_KEYS", "");
    const chat = await chatOnOpenRouterKey();
    await chat.send();
    expect((await chat.replies())[0]).not.toHaveProperty("ownKey");
  });
});
