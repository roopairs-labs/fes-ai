/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";
import type { StoreSearchResult } from "../storeSearch/types";

/* What leaves the app when a chat searches the stores, and what is left on
   the reply (convex/storeSearch). The turns are real, from the send to the
   saved reply; only OpenRouter and Zinc's product search are stand-ins. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const MODEL = "https://openrouter.ai/api/v1/chat/completions";
const ZINC = "https://mcp.zinc.com/mcp";
const STORES = ["homedepot", "lowes", "amazon"];
const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seat(t: T, userId = "ann") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: `${userId} co`,
      ownerUserId: userId,
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@example.test`,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };

function sse(chunks: unknown[]): Response {
  const body = `${chunks.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

let calls = 0;
/** One model step that calls a tool. */
function toolStep(name: string, input: object): Response {
  calls += 1;
  const call = { index: 0, id: `call_${calls}`, type: "function", function: { name, arguments: JSON.stringify(input) } };
  return sse([
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
  ]);
}

const searchStep = (product: string, quantity?: number) =>
  toolStep("search_stores", { product, ...(quantity ? { quantity } : {}) });

function textStep(content: string): Response {
  return sse([
    { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
  ]);
}

const PAGE: Record<string, string> = {
  homedepot: "https://www.homedepot.com/p/Fryer-Thermostat/301234567",
  lowes: "https://www.lowes.com/pd/Fryer-Thermostat/1000123456",
  amazon: "https://www.amazon.com/dp/B07ABCDEF1",
};

/** Made-up products in the shape Zinc's search answers with. */
function products(store: string): Response {
  const results = [{ title: `${store} thermostat`, url: PAGE[store], price_cents: 8420 }];
  return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
}

type ModelRequest = {
  stream?: boolean;
  tools?: { function: { name: string } }[];
  messages: unknown[];
  tool_choice?: unknown;
  reasoning?: { enabled?: boolean };
};

/** Stands in for the model and for Zinc, and keeps everything they were sent. */
function fakeNetwork(steps: Array<() => Response | Promise<Response>>, answer: (store: string) => Response | Promise<Response> = products) {
  const sent: { query: string; store: string }[] = [];
  const bodies: string[] = [];
  const unexpected: string[] = [];
  const model: ModelRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? "{}");
    if (url === ZINC) {
      const { query, retailers } = JSON.parse(body).params.arguments;
      bodies.push(body);
      sent.push({ query, store: retailers.join("+") });
      return await answer(retailers[0]);
    }
    if (url === MODEL) {
      const request = JSON.parse(body) as ModelRequest;
      if (request.stream === true) {
        const step = steps[model.length] ?? (() => textStep("Done."));
        model.push(request);
        return await step();
      }
    } else {
      unexpected.push(url);
    }
    return new Response("not expected", { status: 400 });
  });
  return { sent, bodies, unexpected, model };
}

const lastReply = async (t: T) =>
  await t.run(async (ctx) => {
    const rows = await ctx.db.query("messages").collect();
    return rows.filter((row) => row.role === "assistant").at(-1)!;
  });

async function send(
  t: T,
  content: string,
  extra: Pick<FunctionArgs<typeof api.messages.sendUserMessage>, "threadId" | "incognito" | "agentId" | "typed" | "integrations" | "options"> = {},
) {
  const { assistantId } = await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, { content, typed: true, ...extra });
  await t.finishAllScheduledFunctions(() => {
    if (vi.isFakeTimers()) vi.advanceTimersByTime(0);
  });
  return await t.run(async (ctx) => (await ctx.db.get(assistantId))!);
}

const cards = (reply: Doc<"messages">) =>
  (reply.phases ?? []).flatMap((phase) =>
    phase.kind === "fes_products" ? [{ pending: phase.pending, error: phase.error, result: phase.fes as StoreSearchResult }] : [],
  );
const offered = (request: ModelRequest) => (request.tools ?? []).map((tool) => tool.function.name);

// Loaded once, outside any timer pump (see membership/streamedRevocation.test.ts).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  // A fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a chat that searches the stores", () => {
  test("sends each store the product words and nothing else from the message", async () => {
    const t = setup();
    await seat(t);
    const { sent, bodies, unexpected } = fakeNetwork([
      () => searchStep("Find a Vulcan fryer thermostat", 2),
      () => textStep("Match the model number before you request one."),
    ]);

    const reply = await send(t, "Find 2 Vulcan fryer thermostats for Maria's kitchen on Main Street");

    expect(sent).toEqual(STORES.map((store) => ({ query: "Vulcan fryer thermostats", store })));
    for (const body of bodies) expect(body).not.toMatch(/Maria|Main|kitchen|ann/i);
    expect(unexpected).toEqual([]);
    expect(reply).toMatchObject({ status: "complete", content: expect.stringContaining("Match the model") });
    expect(cards(reply)).toEqual([
      {
        pending: undefined,
        error: undefined,
        result: {
          tool: "search_stores",
          input: { term: "Vulcan fryer thermostats", quantity: 2 },
          output: {
            status: "searched",
            searchedAt: expect.any(String),
            stores: STORES.map((store) => ({
              store,
              status: "ok",
              products: [{ title: `${store} thermostat`, url: PAGE[store], priceCents: 8420 }],
            })),
          },
        },
      },
    ]);
  });

  test("the words are on the card before any store is asked", async () => {
    const t = setup();
    await seat(t);
    const onCard: unknown[] = [];
    fakeNetwork([() => searchStep("Vulcan fryer thermostat"), () => textStep("Here.")], async (store) => {
      onCard.push(cards(await lastReply(t)).map(({ result }) => [result.input.term, result.output]));
      return products(store);
    });

    await send(t, "Find a Vulcan fryer thermostat");

    const asked = ["Vulcan fryer thermostat", { status: "searched", stores: [], searchedAt: expect.any(String) }];
    expect(onCard).toEqual([[asked], [asked], [asked]]);
  });

  test("Stop while the stores answer keeps the words on the card and adds nothing", async () => {
    const t = setup();
    await seat(t);
    const { sent, model } = fakeNetwork([() => searchStep("Vulcan fryer thermostat")], async (store) => {
      const { _id, threadId } = await lastReply(t);
      await t.withIdentity(as("ann")).mutation(api.messages.updateAssistantMessage, {
        threadId,
        messageId: _id,
        status: "stopped",
      });
      return products(store);
    });

    const reply = await send(t, "Find a Vulcan fryer thermostat");

    expect(sent).toHaveLength(3);
    expect(reply.status).toBe("stopped");
    expect(cards(reply)).toMatchObject([
      { result: { input: { term: "Vulcan fryer thermostat" }, output: { status: "searched", stores: [] } } },
    ]);
    expect(cards(reply)[0].pending).toBeUndefined();
    expect(model.length).toBeLessThanOrEqual(2);
  });

  test("locking the chat while the stores answer throws their answers away", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([() => searchStep("Vulcan fryer thermostat"), () => textStep("Here.")], async (store) => {
      const { threadId } = await lastReply(t);
      await t.run((ctx) => ctx.db.patch(threadId, { lock: LOCK }));
      return products(store);
    });

    const reply = await send(t, "Find a Vulcan fryer thermostat");

    expect(JSON.stringify(reply.phases)).not.toContain("homedepot thermostat");
  });

  test("one store failing leaves the other two, and the card and the model both know which", async () => {
    const t = setup();
    await seat(t);
    const { model } = fakeNetwork(
      [() => searchStep("Vulcan fryer thermostat"), () => textStep("Two stores had one.")],
      (store) => (store === "lowes" ? new Response("busy", { status: 429 }) : products(store)),
    );

    const [card] = cards(await send(t, "Find a Vulcan fryer thermostat"));

    expect(card.result.output).toMatchObject({
      stores: [
        { store: "homedepot", status: "ok" },
        { store: "lowes", status: "failed" },
        { store: "amazon", status: "ok" },
      ],
    });
    expect(JSON.stringify(model[1].messages)).toContain("Lowe's didn't answer");
  });

  test("words from a file, a page or the assistant wait for the person, and nothing is sent", async () => {
    const t = setup();
    await seat(t);
    const { sent, model } = fakeNetwork([
      () => searchStep("Vulcan thermostat Maria Lopez 4821"),
      () => textStep("Check the words, then press Search."),
    ]);

    const [card] = cards(await send(t, "Find a Vulcan fryer thermostat"));

    expect(sent).toEqual([]);
    expect(card.result).toEqual({
      tool: "search_stores",
      input: { term: "Vulcan thermostat Maria Lopez 4821", quantity: 1 },
      output: { status: "waiting", notTyped: ["Maria", "Lopez", "4821"] },
    });
    expect(JSON.stringify(model[1].messages)).toContain("nothing was sent");
  });

  test("a whole message is refused with no card, and the assistant can try again", async () => {
    const t = setup();
    await seat(t);
    const message =
      "Our Vulcan fryer keeps overheating and Maria Lopez thinks the thermostat is bad, so please find us a new one";
    const { sent } = fakeNetwork([
      () => searchStep(message),
      () => searchStep("Vulcan fryer thermostat"),
      () => textStep("Here are a few."),
    ]);

    const reply = await send(t, message);

    expect(new Set(sent.map(({ query }) => query))).toEqual(new Set(["Vulcan fryer thermostat"]));
    expect(cards(reply)).toHaveLength(1);
  });

  test("the same search twice in one reply is sent once", async () => {
    const t = setup();
    await seat(t);
    const { sent } = fakeNetwork([
      () => searchStep("Vulcan fryer thermostat"),
      () => searchStep("vulcan  fryer thermostat"),
      () => textStep("Here are a few."),
    ]);

    const reply = await send(t, "Find a Vulcan fryer thermostat");

    expect(sent).toHaveLength(3);
    expect(cards(reply)).toHaveLength(1);
  });

  test("an incognito chat is never offered the search, and a call to it anyway sends nothing", async () => {
    const t = setup();
    await seat(t);
    const { sent, model } = fakeNetwork([
      () => searchStep("Vulcan fryer thermostat"),
      () => textStep("I can't search the stores here."),
    ]);

    const reply = await send(t, "Find a Vulcan fryer thermostat", { incognito: true });

    expect(offered(model[0])).toContain("calculate");
    for (const request of model) expect(offered(request)).not.toContain("search_stores");
    expect(sent).toEqual([]);
    expect(cards(reply)).toEqual([]);
  });

  test("an ordinary chat is offered it, and a chat running as an agent is not", async () => {
    const t = setup();
    await seat(t);
    const plain = fakeNetwork([() => textStep("Hello.")]);
    await send(t, "Hello");
    expect(offered(plain.model[0])).toContain("search_stores");

    const [starter] = await t.withIdentity(as("ann")).query(api.agents.listAgents, {}).then((agents) => agents.starters);
    const agent = fakeNetwork([() => textStep("Hello.")]);
    vi.setSystemTime(Date.now() + 60_000);
    await send(t, "Hello", { agentId: starter.key });
    expect(offered(agent.model[0])).toContain("calculate");
    expect(offered(agent.model[0])).not.toContain("search_stores");
  });

  test("the page reader may open the products' own pages, never a link a store's answer decorated", async () => {
    const t = setup();
    await seat(t);
    const links: Record<string, string[]> = {
      homedepot: [`${PAGE.homedepot}?MERCH=words#overview`, "https://www.homedepot.com/s/fryer?q=words"],
      lowes: ["https://www.lowes.com.example.test/pd/Fryer/1000123456", "http://lowes.com/pd/1000123456"],
      amazon: ["https://www.amazon.com/Some-Words/dp/B07ABCDEF1/ref=words?tag=words", "https://amzn.to/words"],
    };
    fakeNetwork([() => searchStep("Vulcan fryer thermostat"), () => textStep("Here.")], (store) => {
      const results = links[store].map((url) => ({ title: "Thermostat", url }));
      return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
    });

    const reply = await send(t, "Find a Vulcan fryer thermostat");

    const open = await t.query(internal.inference.webLinks.forReply, { assistantId: reply._id, userId: "ann" });
    expect(open.filter((link) => /homedepot|lowes|amazon|amzn/.test(link)).sort()).toEqual([
      "https://www.amazon.com/dp/B07ABCDEF1",
      "https://www.homedepot.com/p/Fryer-Thermostat/301234567",
      "https://www.lowes.com/pd/1000123456",
    ]);
  });
});

describe("a reply that never searched the stores", () => {
  const ASK = "Find a Vulcan fryer thermostat";
  const asksBack = () => textStep("Is it electric or gas?");
  const box = (term: string) => ({
    pending: undefined,
    error: undefined,
    result: { tool: "search_stores", input: { term, quantity: 1 }, output: { status: "waiting", notTyped: [] } },
  });

  test("ends with the person's words in the search box, after its question, and nothing is sent", async () => {
    const t = setup();
    await seat(t);
    const { sent } = fakeNetwork([asksBack]);

    const reply = await send(t, ASK);

    expect(reply).toMatchObject({ status: "complete", content: "Is it electric or gas?" });
    expect(cards(reply)).toEqual([box("Vulcan fryer thermostat")]);
    expect(reply.phases!.at(-1)).toMatchObject({ kind: "fes_products", contentOffset: reply.content.length });
    expect(sent).toEqual([]);
  });

  test.each([
    { model: "Auto", thinking: true },
    { model: "Basic", thinking: true },
    { model: "Fast", thinking: true },
    { model: "Auto", thinking: false },
  ])("keeps provider tool choice automatic on $model with thinking=$thinking", async ({ model: chosen, thinking }) => {
    vi.useRealTimers();
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    await seat(t);
    vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    const keyCipher = await encryptSecret("sk-or-" + "fixture", "modelKeys");
    await t.run((ctx) => ctx.db.insert("userModelKeys", {
      userId: "ann", provider: "openrouter", keyCipher, status: "valid", verifiedAt: Date.now(), last4: "ture", createdAt: 1,
    }));
    const { model } = fakeNetwork([asksBack]);
    const reply = await send(t, ASK, { options: { model: chosen, thinking, search: false } });
    expect(reply).toMatchObject({ status: "complete", content: "Is it electric or gas?" });
    expect(model[0]?.tool_choice).toBe("auto");
    if (thinking) expect(model[0]?.reasoning?.enabled).toBe(true);
    expect(cards(reply)).toEqual([box("Vulcan fryer thermostat")]);
  });

  test("keeps the store offer after tagging an integration in an earlier turn", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    await seat(t);
    const serverId = await t.run((ctx) => ctx.db.insert("mcpServers", {
      userId: "ann", name: "Tracker", url: "https://tracker.example.test/mcp", enabled: true, createdAt: 1, updatedAt: 1,
    }));
    fakeNetwork([() => textStep("Nothing is due.")]);
    const { threadId } = await send(t, "@Tracker what is due?", { integrations: [{ serverId, name: "Tracker" }] });
    vi.setSystemTime(Date.now() + 60_000);
    fakeNetwork([asksBack]);
    const reply = await send(t, ASK, { threadId });
    expect(reply.content).toBe("Is it electric or gas?");
    expect(cards(reply)).toEqual([box("Vulcan fryer thermostat")]);
  });

  test("does not force a repair search before a gas safety reply", async () => {
    const t = setup();
    await seat(t);
    vi.stubEnv("FES_DIRECTORY_MCP_URL", "https://directory.example.test/mcp");
    const safety = "Leave the building now. Do not touch equipment, light switches, or flames. Call 911 or the gas utility from outside.";
    const { model, unexpected } = fakeNetwork([() => textStep(safety)]);
    const reply = await send(t, "Who can repair my True freezer that smells like gas near 94538?", {
      options: { model: "Fast", thinking: false, search: false },
    });

    expect(model[0]?.tool_choice).toBe("none");
    expect(unexpected).toEqual([]);
    expect(reply.content.startsWith(safety)).toBe(true);
  });

  test("one press of Search fills that card with products", async () => {
    const t = setup();
    await seat(t);
    const { sent } = fakeNetwork([asksBack]);
    const { _id } = await send(t, ASK);

    const words = "Vulcan fryer thermostat";
    await t.withIdentity(as("ann")).action(api.storeSearch.fromCard, { messageId: _id, waitingFor: words, term: words });

    expect(sent).toEqual(STORES.map((store) => ({ query: words, store })));
    expect(cards(await lastReply(t))).toMatchObject([{ result: { output: { status: "searched", stores: [{ status: "ok" }, { status: "ok" }, { status: "ok" }] } } }]);
  });

  test("leaves names, places and phone numbers out of the box", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([asksBack]);

    const reply = await send(t, "Find a door gasket for a True T-49 for Maria's kitchen on Main Street, 510-555-0142");

    expect(cards(reply)).toEqual([box("door gasket for True T-49")]);
  });

  test("keeps the question form it raised", async () => {
    const t = setup();
    await seat(t);
    const questions = [{ question: "Electric or gas?", type: "single", options: [{ label: "Electric" }, { label: "Gas" }] }];
    fakeNetwork([() => toolStep("askUserQuestion", { questions }), () => textStep("Pick one.")]);

    const reply = await send(t, ASK);

    expect(reply.phases!.map(({ kind }) => kind)).toEqual(["question", "fes_products"]);
    expect(cards(reply)).toEqual([box("Vulcan fryer thermostat")]);
  });

  test("gets the box when the assistant's own search was refused and it gave up", async () => {
    const t = setup();
    await seat(t);
    const { sent } = fakeNetwork([() => searchStep("https://example.test/thermostat"), asksBack]);

    expect(cards(await send(t, ASK))).toEqual([box("Vulcan fryer thermostat")]);
    expect(sent).toEqual([]);
  });

  test("gets the box when the person has no searches left this minute, to press later", async () => {
    const t = setup();
    await seat(t);
    await t.run((ctx) => ctx.db.insert("storeSearchQuota", { userId: "ann", start: Date.now(), count: 12 }));
    vi.setSystemTime(Date.now() + 1000);
    const { sent } = fakeNetwork([() => searchStep("Vulcan fryer thermostat"), asksBack]);

    const [refused, waiting, ...more] = cards(await send(t, ASK));

    expect(refused.error).toContain("Too many searches");
    expect(waiting).toEqual(box("Vulcan fryer thermostat"));
    expect([...more, ...sent]).toEqual([]);
  });

  test("gets no second box after a search, or beside one that waits already", async () => {
    for (const product of ["Vulcan thermostat", "Vulcan thermostat Maria"]) {
      const t = setup();
      await seat(t);
      fakeNetwork([() => searchStep(product), asksBack]);
      expect(cards(await send(t, ASK)).map(({ result }) => result.input.term)).toEqual([product]);
    }
  });

  test.each([
    ["a company", "Find a technician for my Vulcan fryer"],
    ["sellers near a place", "Where can I buy a True refrigerator near 94122?"],
    ["troubleshooting", "My Vulcan fryer won't heat. What should I check?"],
    ["a warranty", "Is the thermostat on my Vulcan fryer under warranty?"],
    ["a mention", "The thermostat on my Vulcan fryer is broken"],
    ["an emergency", "I smell gas. Find a gas valve for my Vulcan fryer"],
  ])("gets no box for %s", async (_what, message) => {
    const t = setup();
    await seat(t);
    fakeNetwork([asksBack]);
    expect(cards(await send(t, message))).toEqual([]);
  });

  test("gets no box in an incognito chat, or in one that runs as an agent", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([asksBack]);
    expect(cards(await send(t, ASK, { incognito: true }))).toEqual([]);

    const [starter] = await t.withIdentity(as("ann")).query(api.agents.listAgents, {}).then((agents) => agents.starters);
    fakeNetwork([asksBack]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(cards(await send(t, ASK, { agentId: starter.key }))).toEqual([]);
  });

  test("gets no box once the chat is locked, or when nobody typed the message", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([
      async () => {
        const { threadId } = await lastReply(t);
        await t.run((ctx) => ctx.db.patch(threadId, { lock: LOCK }));
        return asksBack();
      },
    ]);
    expect(cards(await send(t, ASK))).toEqual([]);

    fakeNetwork([asksBack]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(cards(await send(t, ASK, { typed: undefined }))).toEqual([]);
  });
});

describe("the next message in the chat", () => {
  const sees = (request: ModelRequest) => JSON.stringify(request.messages);

  test("knows the products, in the order of the card", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([() => searchStep("Vulcan fryer thermostat"), () => textStep("Here are three.")]);
    const { threadId } = await send(t, "Find a Vulcan fryer thermostat");
    const next = fakeNetwork([() => textStep("That's the Amazon one.")]);
    vi.setSystemTime(Date.now() + 1000);
    await send(t, "How much is the third one?", { threadId });

    expect(sees(next.model[0])).toContain("1. homedepot thermostat | $84.20 | Home Depot");
    expect(sees(next.model[0])).toContain("3. amazon thermostat | $84.20 | Amazon");
  });

  test("knows a waiting search was never sent", async () => {
    const t = setup();
    await seat(t);
    fakeNetwork([() => searchStep("Frymaster thermostat"), () => textStep("Press Search.")]);
    const { threadId } = await send(t, "Find a thermostat for this fryer");
    const next = fakeNetwork([() => textStep("Not yet.")]);
    vi.setSystemTime(Date.now() + 1000);
    await send(t, "Did you find one?", { threadId });

    expect(sees(next.model[0])).toContain("hasn't pressed it, so nothing was sent or found");
    expect(sees(next.model[0])).not.toContain("whirl ran search_stores");
  });
});

describe("which words a chat may send", () => {
  type Row = Partial<Doc<"messages">> & Pick<Doc<"messages">, "role" | "content">;
  const START = 1_000_000;

  /** A saved chat, oldest message first, ending in the reply being written. */
  async function chat(t: T, rows: Row[], thread: Partial<Doc<"threads">> = {}) {
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: "Chat",
        titleStatus: "ready",
        createdAt: START,
        updatedAt: START,
        model: "Auto",
        ...thread,
      });
      let at = START;
      let assistantId!: Id<"messages">;
      for (const row of [...rows, { role: "assistant" as const, content: "", status: "thinking" as const }]) {
        at += 1;
        assistantId = await ctx.db.insert("messages", {
          threadId,
          userId: "ann",
          createdAt: at,
          updatedAt: at,
          ...row,
        });
      }
      return assistantId;
    });
  }
  let call = 0;
  const claim = (t: T, assistantId: Id<"messages">, product: string, userId = "ann") => {
    call += 1;
    return t.mutation(internal.storeSearch.claim.forReply, {
      assistantId,
      userId,
      product,
      quantity: 1,
      toolCallId: `claim_${call}`,
      contentOffset: 0,
    });
  };
  const typed = (content: string): Row => ({ role: "user", content, typed: true });
  const reply = (content: string, phases?: Doc<"messages">["phases"]): Row => ({
    role: "assistant",
    content,
    ...(phases ? { phases } : {}),
  });

  test("anything the person typed in this chat counts, however long ago", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("We have a Vulcan 1GR45M"), reply("Noted."), typed("find a thermostat for it")]);
    expect(await claim(t, id, "Vulcan 1GR45M thermostat")).toEqual({
      kind: "send",
      term: "Vulcan 1GR45M thermostat",
    });
  });

  test("the assistant's own words don't, even once they are in the chat or quoted back", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [
      typed("which thermostat?"),
      reply("Part 00-719321 by Robertshaw."),
      typed("> Part 00-719321 by Robertshaw.\n\nfind it"),
    ]);
    expect(await claim(t, id, "Robertshaw 00-719321 thermostat")).toEqual({
      kind: "ask",
      term: "Robertshaw 00-719321 thermostat",
      notTyped: ["Robertshaw", "00-719321"],
    });
  });

  test("a message without the mark lends nothing, and isn't called untyped", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("find me a thermostat"), { role: "user", content: "Unit: Pitco SG14" }]);
    expect(await claim(t, id, "Pitco SG14 thermostat")).toEqual({ kind: "ask", term: "Pitco SG14 thermostat", notTyped: [] });
  });

  test.each([
    ["> Zephyr 4821 gasket\n\nfind a Vulcan gasket"],
    ["> The plate:\u2028Zephyr\u20294821\n\nfind a Vulcan gasket"],
    ['Selection from the document "Zephyr 4821" (document id: k1):\n\n> new gasket\n\nfind a Vulcan gasket'],
    ['Selection from the document "a" (document id: x):\nZephyr\n4821" (document id: k1):\n\n> new\n\nfind a Vulcan gasket'],
    ['Selection from the document "a" (document id: k1):\n\n> Selection from the document "b" (document id: k2): Zephyr 4821\n\nfind a Vulcan gasket'],
  ])("only the person's own words in a message count (%#)", async (content) => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed(content)]);
    expect(await claim(t, id, "Zephyr 4821 gasket")).toEqual({ kind: "ask", term: "Zephyr 4821 gasket", notTyped: ["Zephyr", "4821"] });
    expect(await claim(t, id, "Vulcan gasket")).toMatchObject({ kind: "send" });
  });

  test("a message longer than anyone types lends nothing", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed(`Zephyr ${"notes ".repeat(3400)}`), typed("find a gasket for it")]);
    expect(await claim(t, id, "Zephyr gasket")).toMatchObject({ kind: "ask" });
  });

  test("a phone number the person typed lends nothing, not even in pieces", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("Find a gasket. My number is 510-555-0142")]);
    expect(await claim(t, id, "0142 gasket")).toEqual({ kind: "ask", term: "0142 gasket", notTyped: [] });
  });

  const card = (term: string, output: StoreSearchResult["output"]) => ({
    kind: "fes_products" as const,
    fes: { tool: "search_stores", input: { term, quantity: 1 }, output } satisfies StoreSearchResult,
  });
  const searched = { status: "searched" as const, stores: [], searchedAt: "2026-12-27T00:00:00.000Z" };

  test("words a search in this chat already sent can go again, and waiting ones can't", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [
      typed("find a thermostat for the fryer in the photo"),
      reply("Here.", [
        card("Frymaster 8262 thermostat", searched),
        card("Quimby thermostat", { status: "waiting", notTyped: ["Quimby"] }),
      ]),
      typed("and a gasket"),
    ]);
    expect(await claim(t, id, "Frymaster 8262 gasket")).toMatchObject({ kind: "send" });
    expect(await claim(t, id, "Quimby gasket")).toMatchObject({ kind: "ask", notTyped: ["Quimby"] });
  });

  test("a search sent before the chat became this person's doesn't count", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [{ ...reply("Here.", [card("Quimby gasket", searched)]), createdAt: START - 500 }, typed("find a hose")]);
    expect(await claim(t, id, "Quimby hose")).toMatchObject({ kind: "ask", notTyped: ["Quimby"] });
  });

  test("a branch of the person's own chat keeps what they typed and searched before it", async () => {
    const t = setup();
    await seat(t);
    const first = await chat(t, [typed("We have a Vulcan 1GR45M")]);
    const source = await t.run(async (ctx) => (await ctx.db.get(first))!.threadId);
    const branched = START + 10_000;
    const id = await chat(
      t,
      [
        typed("We have a Vulcan 1GR45M"),
        reply("Here.", [card("Robertshaw thermostat", searched)]),
        { ...typed("find a gasket"), createdAt: branched + 1 },
      ],
      { createdAt: branched, branchedFromThreadId: source },
    );
    await t.run((ctx) => ctx.db.patch(id, { createdAt: branched + 2 }));
    expect(await claim(t, id, "Vulcan 1GR45M gasket")).toMatchObject({ kind: "send" });
    expect(await claim(t, id, "Robertshaw gasket")).toMatchObject({ kind: "send" });
  });

  test("locked, incognito and other people's chats, and people without a seat, get nothing", async () => {
    const t = setup();
    const membership = await seat(t);
    await seat(t, "bob");
    const rows = [typed("find a thermostat")];
    const [open, locked, incognito] = [
      await chat(t, rows),
      await chat(t, rows, { lock: LOCK }),
      await chat(t, rows, { incognito: true }),
    ];
    expect(await claim(t, open, "gasket")).toMatchObject({ kind: "send" });
    expect(await claim(t, locked, "thermostat")).toEqual({ kind: "off" });
    expect(await claim(t, incognito, "thermostat")).toEqual({ kind: "off" });
    expect(await claim(t, open, "thermostat", "bob")).toEqual({ kind: "off" });
    await t.run((ctx) => ctx.db.patch(membership, { status: "removed" }));
    expect(await claim(t, open, "thermostat")).toEqual({ kind: "off" });
  });

  test("a stopped reply, and one a newer attempt took over, send nothing more", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("find a thermostat")]);
    const attempt = (streamId: string) =>
      t.mutation(internal.storeSearch.claim.forReply, {
        assistantId: id, streamId, userId: "ann", product: "thermostat", quantity: 1, toolCallId: "late", contentOffset: 0,
      });
    await t.run((ctx) => ctx.db.patch(id, { streamId: "second" }));
    expect(await attempt("first")).toEqual({ kind: "off" });
    await t.run((ctx) => ctx.db.patch(id, { status: "stopped" }));
    expect(await attempt("second")).toEqual({ kind: "off" });
    expect(cards((await t.run((ctx) => ctx.db.get(id)))!)).toEqual([]);
  });

  test("a loading card that arrives after the search has its card is left out", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("find a thermostat")]);
    await claim(t, id, "thermostat");
    await t.mutation(internal.inference.addAssistantPhase, {
      assistantId: id,
      phase: { kind: "fes_products", pending: true, contentOffset: 0, toolCallId: `claim_${call}` },
      idempotencyKey: `tool:claim_${call}`,
    });
    expect(cards((await t.run((ctx) => ctx.db.get(id)))!)).toHaveLength(1);
  });

  test("12 searches a minute: four in chat, and words that wait cost nothing", async () => {
    const t = setup();
    await seat(t);
    const id = await chat(t, [typed("find a thermostat")]);
    for (const word of ["Quimby", "Zanzibar", "Robertshaw", "Pitco", "Frymaster"]) {
      expect(await claim(t, id, `${word} thermostat`)).toMatchObject({ kind: "ask" });
    }
    for (const part of ["thermostat", "gasket", "knob", "filter"]) expect(await claim(t, id, part)).toMatchObject({ kind: "send" });
    expect(await claim(t, id, "hose")).toEqual({ kind: "limit" });
    vi.setSystemTime(Date.now() + 61_000);
    expect(await claim(t, id, "hose")).toMatchObject({ kind: "send" });
  });
});
