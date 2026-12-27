/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import type { StoreSearchResult } from "../storeSearch/types";

/* The store search a person runs by hand: from a card that waits in their
   chat, from a purchase request, or one store at a time. Zinc's product search
   is a stand-in, so what it receives here is everything that would leave the
   app. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

async function seat(t: T, userId = "ann") {
  await t.run(async (ctx) => {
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
  });
}

const PAGE: Record<string, string> = {
  homedepot: "https://www.homedepot.com/p/Fryer-Thermostat/301234567",
  lowes: "https://www.lowes.com/pd/Fryer-Thermostat/1000123456",
  amazon: "https://www.amazon.com/dp/B07ABCDEF1",
};
const found = (store: string) => ({ title: `${store} thermostat`, url: PAGE[store], priceCents: 8420 });

/** Made-up products in the shape Zinc's search answers with. */
function answers(store: string): Response {
  const results = [{ title: `${store} thermostat`, url: PAGE[store], price_cents: 8420 }];
  return Response.json({ jsonrpc: "2.0", id: 1, result: { structuredContent: { results } } });
}

function stores(answer: (store: string) => Response | Promise<Response> = answers) {
  const sent: { query: string; store: string }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "https://mcp.zinc.com/mcp") throw new Error(`Unexpected request to ${String(input)}`);
    const { query, retailers } = JSON.parse(String(init?.body)).params.arguments;
    sent.push({ query, store: retailers.join("+") });
    return await answer(retailers[0]);
  });
  return sent;
}

const WAITING: StoreSearchResult = {
  tool: "search_stores",
  input: { term: "Frymaster 8262 thermostat", quantity: 2 },
  output: { status: "waiting", notTyped: ["Frymaster", "8262"] },
};
const PROSE = { kind: "thought" as const, durationMs: 900 };
const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

/** A finished reply with a store search card waiting in it. */
async function waitingChat(t: T, thread: Partial<Doc<"threads">> = {}, result: StoreSearchResult = WAITING) {
  return await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Chat",
      titleStatus: "ready",
      createdAt: 1,
      updatedAt: 1,
      model: "Auto",
      ...thread,
    });
    return await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "assistant",
      content: "Check the words, then press Search.",
      status: "complete",
      phases: [PROSE, { kind: "fes_products", fes: result, contentOffset: 12 }, PROSE],
      createdAt: 2,
      updatedAt: 2,
    });
  });
}

const press = (t: T, messageId: Id<"messages">, term = "Frymaster 8262 thermostat", who: string | null = "ann") =>
  (who ? t.withIdentity(as(who)) : t).action(api.storeSearch.fromCard, {
    messageId,
    waitingFor: WAITING.input.term,
    term,
  });
const phases = async (t: T, id: Id<"messages">) => (await t.run((ctx) => ctx.db.get(id)))!.phases!;
const card = async (t: T, id: Id<"messages">) => (await phases(t, id))[1] as { fes: StoreSearchResult; contentOffset?: number };

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("pressing Search on a waiting card", () => {
  test("sends every store the words in the box, and saves their answers on that card", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const id = await waitingChat(t);
    await press(t, id, "  Frymaster   8262 hi-limit ");

    expect(sent).toEqual([
      { query: "Frymaster 8262 hi-limit", store: "homedepot" },
      { query: "Frymaster 8262 hi-limit", store: "lowes" },
      { query: "Frymaster 8262 hi-limit", store: "amazon" },
    ]);
    const [before, saved, after] = await phases(t, id);
    expect([before, after]).toEqual([PROSE, PROSE]);
    expect(saved).toEqual({
      kind: "fes_products",
      contentOffset: 12,
      fes: {
        tool: "search_stores",
        input: { term: "Frymaster 8262 hi-limit", quantity: 2 },
        output: {
          status: "searched",
          stores: ["homedepot", "lowes", "amazon"].map((store) => ({ store, status: "ok", products: [found(store)] })),
          searchedAt: expect.any(String),
        },
      },
    });
  });

  test("a store that fails is named, and the other two still show", async () => {
    const t = setup();
    await seat(t);
    stores((store) => (store === "lowes" ? new Response("busy", { status: 503 }) : answers(store)));
    const id = await waitingChat(t);
    await press(t, id);
    expect((await card(t, id)).fes.output).toMatchObject({
      stores: [
        { store: "homedepot", products: [found("homedepot")] },
        { store: "lowes", status: "failed" },
        { store: "amazon", products: [found("amazon")] },
      ],
    });
  });

  test("when no store answers, it says so and the card keeps waiting", async () => {
    const t = setup();
    await seat(t);
    stores(() => new Response("busy", { status: 503 }));
    const id = await waitingChat(t);
    await expect(press(t, id)).rejects.toThrow("None of the stores answered. Try again in a minute.");
    expect((await card(t, id)).fes).toEqual(WAITING);
  });

  test("a link or an email is refused before anything is sent", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const id = await waitingChat(t);
    for (const term of ["https://www.lowes.com/pd/1000", "ann@example.test", "x", "y".repeat(121)]) {
      await expect(press(t, id, term)).rejects.toThrow();
    }
    expect(sent).toEqual([]);
    expect((await card(t, id)).fes).toEqual(WAITING);
  });

  test.each<[string, Partial<Doc<"threads">>]>([
    ["a locked chat", { lock: LOCK }],
    ["an incognito chat", { incognito: true }],
    ["someone else's chat", { userId: "bob" }],
  ])("%s sends nothing and doesn't change", async (_name, thread) => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const id = await waitingChat(t, thread);
    await expect(press(t, id)).rejects.toThrow("This search isn't waiting any more.");
    expect(sent).toEqual([]);
    expect((await card(t, id)).fes).toEqual(WAITING);
  });

  test("nobody signed out or without a seat can run it", async () => {
    const t = setup();
    const sent = stores();
    const id = await waitingChat(t);
    await expect(press(t, id, undefined, null)).rejects.toThrow("Sign in");
    await expect(press(t, id)).rejects.toThrow("does not have access");
    expect(sent).toEqual([]);
  });

  test("a card runs once: a second press sends nothing", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const id = await waitingChat(t);
    await press(t, id);
    await expect(press(t, id)).rejects.toThrow("This search isn't waiting any more.");
    expect(sent).toHaveLength(3);
  });

  test("two tabs pressing at once ask the stores once, and the card keeps the words they were sent", async () => {
    const t = setup();
    await seat(t);
    const id = await waitingChat(t);
    let second: Promise<unknown> | undefined;
    const sent = stores(async (store) => {
      second ??= press(t, id, "Pitco igniter").catch((error: Error) => error.message);
      await second;
      return answers(store);
    });
    await press(t, id);

    expect(await second).toContain("This search is already running.");
    expect(sent.map(({ query }) => query)).toEqual(Array(3).fill("Frymaster 8262 thermostat"));
    expect((await card(t, id)).fes).toMatchObject({
      input: { term: "Frymaster 8262 thermostat" },
      output: { status: "searched" },
    });
  });

  test("a search that was cut off can be run again after 20 seconds, and can't answer late", async () => {
    vi.useFakeTimers();
    const t = setup();
    await seat(t);
    const sent = stores();
    const output = { status: "waiting" as const, notTyped: ["Frymaster", "8262"], askedAt: Date.now() };
    const id = await waitingChat(t, {}, { ...WAITING, output });
    vi.setSystemTime(Date.now() + 19_000);
    await expect(press(t, id)).rejects.toThrow("This search is already running.");
    expect(sent).toEqual([]);

    vi.setSystemTime(Date.now() + 1_000);
    const late = { messageId: id, userId: "ann", waitingFor: WAITING.input.term, askedAt: output.askedAt, term: "late", stores: [] };
    stores(async (store) => {
      await expect(t.mutation(internal.storeSearch.card.fill, late)).rejects.toThrow("isn't waiting any more");
      return answers(store);
    });
    await press(t, id);
    expect((await card(t, id)).fes).toMatchObject({ input: { term: "Frymaster 8262 thermostat" }, output: { status: "searched" } });
  });

  test.each<[string, (t: T, id: Id<"messages">) => Promise<void>]>([
    [
      "the chat is locked",
      (t, id) =>
        t.run(async (ctx) => {
          await ctx.db.patch((await ctx.db.get(id))!.threadId, { lock: LOCK });
        }),
    ],
    [
      "the person loses their seat",
      (t) =>
        t.run(async (ctx) => {
          for (const { _id } of await ctx.db.query("memberships").collect()) await ctx.db.patch(_id, { status: "removed" });
        }),
    ],
  ])("if %s while the stores answer, the results are thrown away", async (_name, change) => {
    const t = setup();
    await seat(t);
    const id = await waitingChat(t);
    stores(async (store) => {
      await change(t, id);
      return answers(store);
    });
    await expect(press(t, id)).rejects.toThrow("This search isn't waiting any more.");
    expect((await card(t, id)).fes).toEqual({ ...WAITING, output: { ...WAITING.output, askedAt: expect.any(Number) } });
  });

  test("with two cards waiting in one reply, only the one pressed runs", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const id = await waitingChat(t);
    const other = { ...WAITING, input: { term: "Pitco igniter", quantity: 1 } };
    await t.run(async (ctx) => {
      const { phases } = (await ctx.db.get(id))!;
      await ctx.db.patch(id, { phases: [{ kind: "fes_products", fes: other }, ...phases!] });
    });
    await press(t, id);
    expect(sent.map(({ query }) => query)).toEqual(Array(3).fill("Frymaster 8262 thermostat"));
    const [first, , second] = (await phases(t, id)) as { fes: StoreSearchResult }[];
    expect(first.fes).toEqual(other);
    expect(second.fes.output.status).toBe("searched");
  });

  test("takes three of the 12 searches a minute, one for each store", async () => {
    vi.useFakeTimers();
    const t = setup();
    await seat(t);
    const sent = stores();
    for (let i = 0; i < 4; i += 1) await press(t, await waitingChat(t));
    const fifth = await waitingChat(t);
    await expect(press(t, fifth)).rejects.toThrow("Too many searches. Please wait a minute.");
    expect(sent).toHaveLength(12);

    vi.setSystemTime(Date.now() + 61_000);
    await press(t, fifth);
    expect(sent).toHaveLength(15);
  });
});

describe("searching from a purchase request", () => {
  const search = (t: T, term: string, who: string | null = "ann") =>
    (who ? t.withIdentity(as(who)) : t).action(api.storeSearch.everyStore, { term });
  const ok = (store: string) => ({ store, status: "ok", products: [found(store)] });

  test("asks every store for the words in the box, and nothing more", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    expect(await search(t, "  Vulcan   thermostat ")).toEqual([ok("homedepot"), ok("lowes"), ok("amazon")]);
    expect(sent).toEqual(
      ["homedepot", "lowes", "amazon"].map((store) => ({ query: "Vulcan thermostat", store })),
    );
  });

  test("sends nothing for a link, an email, or someone without a seat", async () => {
    const t = setup();
    const sent = stores();
    await expect(search(t, "Vulcan thermostat")).rejects.toThrow("does not have access");
    await expect(search(t, "Vulcan thermostat", null)).rejects.toThrow("Sign in");
    await seat(t);
    for (const term of ["https://www.lowes.com/pd/1000", "ann@example.test", "x"]) {
      await expect(search(t, term)).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });

  test("a store that fails is named as failed, and the others still count", async () => {
    const t = setup();
    await seat(t);
    stores((store) => (store === "lowes" ? new Response("busy", { status: 503 }) : answers(store)));
    expect(await search(t, "Vulcan thermostat")).toEqual([
      ok("homedepot"),
      { store: "lowes", status: "failed" },
      ok("amazon"),
    ]);
  });

  test("says so when no store answers", async () => {
    const t = setup();
    await seat(t);
    stores(() => new Response("busy", { status: 503 }));
    await expect(search(t, "Vulcan thermostat")).rejects.toThrow("None of the stores answered. Try again in a minute.");
  });

  test("counts one search for each store, against the same limit as the chat", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    await press(t, await waitingChat(t));
    for (let i = 0; i < 3; i += 1) await search(t, "Vulcan thermostat");
    await expect(search(t, "Vulcan thermostat")).rejects.toThrow("Too many searches. Please wait a minute.");
    expect(sent).toHaveLength(12);
  });
});

describe("searching one store", () => {
  const search = (t: T, term: string, store: "homedepot" | "lowes" | "amazon" = "lowes") =>
    t.withIdentity(as("ann")).action(api.storeSearch.products, { term, store });

  test("asks that store for the words the person typed", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    expect(await search(t, "  Vulcan   thermostat ")).toEqual([found("lowes")]);
    expect(sent).toEqual([{ query: "Vulcan thermostat", store: "lowes" }]);
  });

  test("sends nothing for a link, an email, or someone without a seat", async () => {
    const t = setup();
    const sent = stores();
    await expect(search(t, "Vulcan thermostat")).rejects.toThrow("does not have access");
    await expect(t.action(api.storeSearch.products, { term: "Vulcan thermostat", store: "lowes" })).rejects.toThrow("Sign in");
    await seat(t);
    for (const term of ["https://www.lowes.com/pd/1000", "www.lowes.com/pd/1000", "ann@example.test", "x"]) {
      await expect(search(t, term)).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });

  test("a name as short as 3M and one of 120 characters both go out", async () => {
    const t = setup();
    await seat(t);
    const sent = stores();
    const longest = `${"gasket ".repeat(16)}for door`;
    expect(longest).toHaveLength(120);
    await search(t, "3M");
    await search(t, longest);
    expect(sent.map(({ query }) => query)).toEqual(["3M", longest]);
  });

  test.each<[string, () => Response]>([
    ["is down", () => new Response("busy", { status: 503 })],
    ["answers with a page", () => new Response("<html></html>")],
    [
      "can't be reached",
      () => {
        throw new TypeError("connect ECONNREFUSED 10.0.0.1:443");
      },
    ],
  ])("a store that %s reads plainly, without the cause", async (_name, answer) => {
    const t = setup();
    await seat(t);
    stores(answer);
    const failure = await search(t, "Vulcan thermostat").catch((error: Error) => error.message);
    expect(failure).toContain("Store search is unavailable. Try again or paste a product link in Orders.");
    expect(failure).not.toMatch(/ECONNREFUSED|html|503/);
  });

  test("shares its 12 a minute with the cards", async () => {
    vi.useFakeTimers();
    const t = setup();
    await seat(t);
    const sent = stores();
    await press(t, await waitingChat(t));
    for (let i = 0; i < 9; i += 1) await search(t, "thermostat");
    await expect(search(t, "thermostat")).rejects.toThrow("Too many searches. Please wait a minute.");
    expect(sent).toHaveLength(12);
  });
});
