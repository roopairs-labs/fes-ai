/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { as, KEYS } from "../modelKeys/ownKeys.fixtures";
import { modelKeySentinel } from "../modelKeys/resolve";
import {
  ANN, ANSWERS, choose, connect, listModel, replies, saveKey, send, settle, setup, SHARED_KEY, startProviders,
  stubRunOutEnv,
} from "./runOut.fixtures";

/* What a reply takes with it when it moves: an approval it was running under,
   and whose key may be spent from then on. */

const chatgptRanOut = { kind: "plan" as const, provider: "chatgpt" as const };

beforeAll(async () => {
  const modules = import.meta.glob("/convex/**/*.ts");
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/imageWorker.ts"];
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

async function sentOnChatgpt(choice: "next" | "credits") {
  const t = await setup();
  const world = startProviders();
  world.answers.chatgpt = ANSWERS.limit;
  await connect(t, "chatgpt");
  await choose(t, choice);
  return { t, ...world };
}

const move = (assistantId: Awaited<ReturnType<typeof send>>["assistantId"], streamId: string) => ({
  assistantId, streamId, ranOut: chatgptRanOut,
});

test("an approved action comes along to the run that replaces its own", async () => {
  const { t } = await sentOnChatgpt("next");
  await connect(t, "grok");
  const { assistantId, streamId, threadId } = await send(t);
  const approvalId = await t.run((ctx) =>
    ctx.db.insert("agentApprovals", {
      userId: ANN, threadId, assistantId, agentKey: "a", agentName: "A", integration: "Parts",
      tool: "order", arguments: "{}", status: "approved", continuationStreamId: streamId!,
      createdAt: 0, decidedAt: 0,
    }),
  );

  expect(await t.mutation(internal.aiPlans.runOut.move, move(assistantId, streamId!))).toBe(true);
  const [reply] = await replies(t);
  expect(reply!.streamId).not.toBe(streamId);
  expect((await t.run((ctx) => ctx.db.get(approvalId)))?.continuationStreamId).toBe(reply!.streamId);
});

test("a move to their own OpenRouter key never falls back to ours", async () => {
  const { t, asked } = await sentOnChatgpt("next");
  await saveKey(t, "openrouter");
  const { assistantId, streamId } = await send(t);
  expect(await t.mutation(internal.aiPlans.runOut.move, move(assistantId, streamId!))).toBe(true);
  await as(t, ANN).mutation(api.modelKeys.manage.remove, { provider: "openrouter" });
  await settle(t);

  expect((await replies(t))[0]).toMatchObject({ status: "error", content: modelKeySentinel("key_gone") });
  expect(asked.map(({ who }) => who)).not.toContain("openrouter");
});

describe("a picture painted for a reply on credits", () => {
  test.each([
    ["credits", SHARED_KEY],
    ["next", KEYS.openrouter],
  ] as const)("after moving with %s is paid for by the right key", async (choice, key) => {
    const { t } = await sentOnChatgpt(choice);
    vi.stubEnv("AUTUMN_SECRET_KEY", choice === "credits" ? "fixture-only" : "");
    await saveKey(t, "openrouter");
    await listModel(t);
    const { assistantId, streamId, threadId } = await send(t);
    expect(await t.mutation(internal.aiPlans.runOut.move, move(assistantId, streamId!))).toBe(true);
    const [reply] = await replies(t);
    await t.run((ctx) =>
      ctx.db.patch(assistantId, { phases: [{ kind: "image", prompt: "a fan", callIdx: 0, pending: true }] }),
    );
    const painted: string[] = [];
    const providers = fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (!new URL(request.url).pathname.includes("/images")) return await providers(request);
      painted.push(request.headers.get("authorization") ?? "");
      return Response.json({ error: { message: "No." } }, { status: 400 });
    });

    await t.action(internal.imageWorker.paintImage, {
      assistantId, threadId, userId: ANN, callIdx: 0, streamId: reply!.streamId!, billingKey: "paint",
      skipBalanceCharge: true,
    });
    expect(painted).toEqual([`Bearer ${key}`]);
  });
});
