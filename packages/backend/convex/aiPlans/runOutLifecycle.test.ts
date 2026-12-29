/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { addBillingSeat, autumnFixture, seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { as, KEYS } from "../modelKeys/ownKeys.fixtures";
import { setOwnConnections, workspace } from "./controls.fixtures";
import { planSentinel } from "./problems";
import {
  ANN, ANSWERS, ask, CHATGPT, choose, connect, GROK, listModel, replies, said, saveKey, send, settle, setup,
  SHARED_KEY, SLUG, startProviders, stubRunOutEnv, type T,
} from "./runOut.fixtures";

/* A reply that moves on, and everything that can happen around it: Stop, a
   changed setting, a message waiting behind it, Try again, and credits. */

const LIMITED = { status: "error", content: planSentinel("chatgpt", "limit_reached") };
const options = { model: CHATGPT, thinking: false, search: false };
const chatgptRanOut = { kind: "plan" as const, provider: "chatgpt" as const };

beforeAll(async () => {
  const modules = import.meta.glob("/convex/**/*.ts");
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubRunOutEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function chatgptOut(choice: "ask" | "next" | "credits" = "next") {
  const t = await setup();
  const world = startProviders();
  world.answers.chatgpt = ANSWERS.limit;
  await connect(t, "chatgpt");
  await connect(t, "grok");
  await choose(t, choice);
  return { t, ...world };
}

const stop = (t: T, reply: { threadId: Id<"threads">; _id: Id<"messages">; streamId?: string }) =>
  as(t, ANN).mutation(api.messages.updateAssistantMessage, {
    threadId: reply.threadId, messageId: reply._id, streamId: reply.streamId, status: "stopped",
  });

describe("Stop", () => {
  test("pressed before it moves wins", async () => {
    const { t, answers, who } = await chatgptOut();
    answers.chatgpt = async () => {
      await stop(t, (await replies(t))[0]!);
      return ANSWERS.limit();
    };
    const reply = await ask(t);

    expect(reply.status).toBe("stopped");
    expect(reply).not.toHaveProperty("switched");
    expect(who()).toEqual(["chatgpt"]);
  });

  test("pressed on the run it moved off still stops it", async () => {
    const { t, answers } = await chatgptOut();
    let first: Awaited<ReturnType<typeof replies>>[number];
    answers.chatgpt = async () => {
      first = (await replies(t))[0]!;
      return ANSWERS.limit();
    };
    answers.grok = async () => {
      await stop(t, first);
      return ANSWERS.text(said("grok"));
    };
    const reply = await ask(t);

    expect(reply.streamId).not.toBe(first!.streamId);
    expect(reply.status).toBe("stopped");
    expect(reply.content).toBe("");
  });

  test("from a run before Try again still doesn't stop the new one", async () => {
    const { t, answers } = await chatgptOut();
    const reply = await ask(t);
    answers.grok = async () => {
      await stop(t, reply);
      return ANSWERS.text(said("grok"));
    };
    await as(t, ANN).mutation(api.messages.resetAssistantMessage, { threadId: reply.threadId, messageId: reply._id });
    await settle(t);
    expect((await replies(t))[0]).toMatchObject({ status: "complete" });
  });
});

describe("a change while it is failing", () => {
  test.each<[string, (t: T) => Promise<unknown>]>([
    ["the choice back to Ask me", (t) => choose(t, "ask")],
    ["the workspace turning own plans off", (t) => setOwnConnections(t, "olive", false)],
    ["the next plan paused", (t) => as(t, ANN).mutation(api.aiPlans.connections.setPaused, { provider: "grok", paused: true })],
    ["the chat locked", (t) => t.run(async (ctx) => {
      const thread = (await ctx.db.query("threads").collect())[0]!;
      const lock = { version: 1, salt: "s", iterations: 1, passwordWrapped: "p", recoveryWrapped: "r" };
      await ctx.db.patch(thread._id, { lock });
    })],
  ])("is respected: %s", async (_, change) => {
    const { t, answers, who } = await chatgptOut();
    await workspace(t, { olive: "owner", [ANN]: "member" });
    answers.chatgpt = async () => {
      await change(t);
      return ANSWERS.limit();
    };
    const reply = await ask(t);

    expect(reply).toMatchObject(LIMITED);
    expect(reply).not.toHaveProperty("switched");
    expect(who()).toEqual(["chatgpt"]);
  });

  test("is respected: a removed seat", async () => {
    const { t } = await chatgptOut();
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    await workspace(t, { olive: "owner", [ANN]: "member" });
    const { assistantId, streamId } = await send(t);
    await t.run(async (ctx) => {
      const seats = await ctx.db.query("memberships").collect();
      await ctx.db.patch(seats.find((seat) => seat.userId === ANN)!._id, { status: "removed" });
    });
    const move = { assistantId, streamId: streamId!, ranOut: chatgptRanOut };
    expect(await t.mutation(internal.aiPlans.runOut.move, move)).toBe(false);
  });

  test.each(["next", "credits"] as const)("is respected: everything switched off, with %s still saved", async (choice) => {
    const { t } = await chatgptOut(choice);
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    const { assistantId, streamId } = await send(t);
    const [before] = await replies(t);
    vi.stubEnv("FES_AI_PLANS", "");
    vi.stubEnv("FES_OWN_KEYS", "");
    const move = { assistantId, streamId: streamId!, ranOut: chatgptRanOut };
    expect(await t.mutation(internal.aiPlans.runOut.move, move)).toBe(false);
    expect((await replies(t))[0]).toEqual(before);
  });

  test("a run that has already moved can't move again", async () => {
    const { t } = await chatgptOut();
    const { assistantId, streamId } = await send(t);
    const move = { assistantId, streamId: streamId!, ranOut: chatgptRanOut };
    expect(await t.mutation(internal.aiPlans.runOut.move, move)).toBe(true);
    expect(await t.mutation(internal.aiPlans.runOut.move, move)).toBe(false);
    expect((await replies(t))[0]!.switched?.ranOut).toHaveLength(1);
  });

  test.each(["stopped", "complete", "error", "deleted"] as const)("a %s reply never moves", async (ending) => {
    const { t } = await chatgptOut();
    const { assistantId, streamId } = await send(t);
    await t.run((ctx) =>
      ending === "deleted" ? ctx.db.delete(assistantId) : ctx.db.patch(assistantId, { status: ending }),
    );
    const move = { assistantId, streamId: streamId!, ranOut: chatgptRanOut };
    expect(await t.mutation(internal.aiPlans.runOut.move, move)).toBe(false);
  });

});

test("a message waiting behind it starts only once it has been answered", async () => {
  const { t, answers, who } = await chatgptOut();
  let threadId: Id<"threads">;
  answers.chatgpt = async (nth) => {
    if (nth === 1) {
      await as(t, ANN).mutation(api.messageQueue.enqueue, { threadId, content: "and the freezer", options });
    }
    return ANSWERS.limit();
  };
  ({ threadId } = await send(t));
  await settle(t);

  expect(who()).toEqual(["chatgpt", "grok", "chatgpt", "grok"]);
  expect(await replies(t)).toMatchObject([
    { status: "complete", content: said("grok") },
    { status: "complete", content: said("grok") },
  ]);
});

describe("Try again on a reply that moved", () => {
  const again = async (t: T, onDefaultModel?: "Auto") => {
    const [reply] = await replies(t);
    await as(t, ANN).mutation(api.messages.resetAssistantMessage, {
      threadId: reply!.threadId, messageId: reply!._id, onDefaultModel,
    });
    await settle(t);
    return (await replies(t))[0]!;
  };

  test("starts from the pick it was sent with", async () => {
    const { t, answers, who } = await chatgptOut();
    await ask(t);
    delete answers.chatgpt;
    const reply = await again(t);

    expect(who()).toEqual(["chatgpt", "grok", "chatgpt"]);
    expect(reply).toMatchObject({ status: "complete", content: said("chatgpt"), model: CHATGPT });
    expect(reply).not.toHaveProperty("switched");
    expect(reply).not.toHaveProperty("ownKey");
  });

  test("goes by the choice as it is now", async () => {
    const { t, who } = await chatgptOut();
    await ask(t);
    await choose(t, "ask");
    const reply = await again(t);

    expect(reply).toMatchObject(LIMITED);
    expect(reply).not.toHaveProperty("switched");
    expect(who()).toEqual(["chatgpt", "grok", "chatgpt"]);
  });

  test("does the same from the message above it", async () => {
    const { t, who } = await chatgptOut();
    await ask(t);
    await choose(t, "ask");
    const asked = (await t.run((ctx) => ctx.db.query("messages").collect())).find(({ role }) => role === "user")!;
    await as(t, ANN).mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: asked.threadId, userMessageId: asked._id,
    });
    await settle(t);
    expect((await replies(t))[0]).toMatchObject(LIMITED);
    expect(who()).toEqual(["chatgpt", "grok", "chatgpt"]);
  });

  test("goes to FES AI when they ask for that", async () => {
    const { t, answers } = await chatgptOut();
    answers.grok = ANSWERS.limit;
    await ask(t);
    const reply = await again(t, "Auto");
    expect(reply).toMatchObject({ status: "complete", content: said("openrouter"), model: "Auto" });
    expect(reply).not.toHaveProperty("switched");
  });
});

test("a branch of the chat keeps the note", async () => {
  const { t } = await chatgptOut();
  const reply = await ask(t);
  const { threadId } = await as(t, ANN).mutation(api.threads.branchThread, {
    threadId: reply.threadId, messageId: reply._id,
  });
  const copies = (await replies(t)).filter((message) => message.threadId === threadId);
  expect(copies).toMatchObject([{ switched: { to: { provider: "grok" } } }]);
});

describe("Use my credits", () => {
  const PAID = { features: { usage: { balance: 100 }, extra_usage: { balance: 0 }, messages: { balance: 20 } } };
  const FREE = { features: { usage: { balance: 0 }, extra_usage: { balance: 0 }, messages: { balance: 20 } } };

  async function billed(customer: typeof PAID, plan: string) {
    const t = await setup();
    vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
    vi.stubEnv("FES_WORKSPACE_BILLING", "on");
    const world = startProviders(async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith("/v1/customers")) {
        return Response.json({ id: "company", products: [{ id: plan, status: "active" }], features: customer.features });
      }
      return (await autumnFixture(request, customer)) ?? Response.json({ allowed: true, success: true, id: "event", code: "event_received" });
    });
    world.answers.chatgpt = ANSWERS.limit;
    await t.run(async (ctx) => {
      const id = await seedBillingWorkspace(ctx, "olive");
      await addBillingSeat(ctx, ANN, id);
    });
    await connect(t, "chatgpt");
    await choose(t, "credits");
    await saveKey(t, "openrouter");
    return { t, ...world };
  }

  test("runs on FES AI's own model and our key, never theirs, and says so", async () => {
    const { t, asked } = await billed(PAID, "turbo");
    const reply = await ask(t);

    expect(asked.map(({ who }) => who)).toEqual(["chatgpt", "openrouter"]);
    expect(asked[1]!.key).toBe(SHARED_KEY);
    expect(asked[1]!.key).not.toBe(KEYS.openrouter);
    expect(reply).toMatchObject({
      status: "complete",
      content: said("openrouter"),
      model: "Auto",
      switched: { ranOut: [chatgptRanOut], to: { kind: "credits" } },
    });
    expect((await t.run((ctx) => ctx.db.get(reply.threadId)))?.model).toBe(CHATGPT);
  });

  test("is still stopped by an empty balance", async () => {
    const { t, asked } = await billed({ features: { usage: { balance: 0 }, extra_usage: { balance: 0 }, messages: { balance: 0 } } }, "turbo");
    const reply = await ask(t);

    expect(reply.status).toBe("error");
    expect(reply.content).toMatch(/^__/);
    expect(asked.map(({ who }) => who)).toEqual(["chatgpt"]);
  });

  test("on the free plan takes the free model and a free message", async () => {
    const { t, asked } = await billed(FREE, "free");
    const reply = await ask(t);

    expect(reply).toMatchObject({ status: "complete", switched: { to: { kind: "credits" } } });
    expect(asked[1]!.key).toBe(SHARED_KEY);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toHaveLength(1);
  });

  test("does nothing once billing is off", async () => {
    const { t, asked } = await billed(PAID, "turbo");
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    expect(await ask(t)).toMatchObject(LIMITED);
    expect(asked.map(({ who }) => who)).toEqual(["chatgpt"]);
  });

  test("never follows Use my next plan or key", async () => {
    const { t, answers, asked } = await billed(PAID, "turbo");
    answers.grok = ANSWERS.limit;
    await as(t, ANN).mutation(api.modelKeys.manage.remove, { provider: "openrouter" });
    await connect(t, "grok");
    await choose(t, "next");
    expect(await ask(t)).toMatchObject({ status: "error", content: planSentinel("grok", "limit_reached") });
    expect(asked.map(({ who }) => who)).toEqual(["chatgpt", "grok"]);
  });
});
