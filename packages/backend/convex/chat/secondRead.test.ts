/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { PAID_PRODUCT_IDS } from "../inference/billing";
import schema from "../schema";
import { autumnFixture } from "../../tests/fixtures/autumn";

/* A turn reads the chat before it knows which model runs: the free tier has
   its own, whatever was picked. When that one takes less, the turn reads the
   chat again. The whole turn runs here. Only the billing and model hosts are
   stood in for. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };

type Sent = { model: string; messages: { role: string; content: unknown }[] };
/** What the model was asked. The title job doesn't stream. */
let asked: Sent[] = [];
/** What the billing host answers for Ann, with room left on her meter. */
const FREE = { id: "ann", products: [], features: { messages: { balance: 5 } } };
const PAID = { id: "ann", products: [{ id: PAID_PRODUCT_IDS[0], status: "active" }], features: { usage: { balance: 5 } } };
let customer: typeof FREE | typeof PAID = FREE;
/** Runs when the turn asks about the plan, which is between the two reads. */
let onPlanCheck = async () => {};

const reply = () =>
  new Response(
    [
      { choices: [{ index: 0, delta: { role: "assistant", content: "Noted." }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]
      .map((part) => `data: ${JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", ...part })}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } },
  );

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  asked = [];
  customer = FREE;
  onPlanCheck = async () => {};
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname === "api.useautumn.com") {
      if (pathname.startsWith("/v1/customers/")) await onPlanCheck();
      return autumnFixture(request, customer);
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as Sent & { stream?: boolean };
    if (body.stream !== true) return new Response("not expected", { status: 400 });
    asked.push(body);
    return reply();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Ann's chat with one long file in it, on a free tier whose model takes little. */
async function longChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    await seedBillingWorkspace(ctx, ANN.subject);
    await ctx.db.insert("models", {
      slug: "acme/small",
      displayName: "Small",
      company: "Acme",
      modelName: "Small",
      tier: "Fast",
      enabled: true,
      capabilities: { vision: false, files: false, audio: false, reasoning: false, tools: true, imageOutput: false, contextLength: 32_000 },
      createdAt: 1,
      updatedAt: 1,
    });
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Walk-in", titleStatus: "ready", createdAt: 1, updatedAt: 1 });
    const row = { threadId, userId: "ann" };
    const text = "check the fan motor and ".repeat(12_500);
    await ctx.db.insert("messages", { ...row, role: "user", content: "unit 4 is on the north roof", createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("messages", { ...row, role: "assistant", content: "Got it.", status: "complete", createdAt: 2, updatedAt: 2 });
    await ctx.db.insert("messages", { ...row, role: "user", content: "read this", attachments: [{ id: "a", name: "manual.txt", size: text.length, type: "text/plain", text }], createdAt: 3, updatedAt: 3 });
    await ctx.db.insert("messages", { ...row, role: "assistant", content: "Read it.", status: "complete", createdAt: 4, updatedAt: 4 });
    return threadId;
  });
  return { t, threadId };
}

async function ask({ t, threadId }: Awaited<ReturnType<typeof longChat>>, picked: "Auto" | "Image" | "Fast" = "Auto") {
  await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, { threadId, content: "which unit?", options: { model: picked, search: false, thinking: false } });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  expect(asked).toHaveLength(1);
  const [{ model, messages }] = asked as [Sent];
  const text = (system: boolean) => JSON.stringify(messages.filter((message) => (message.role === "system") === system));
  return { model, chat: text(false), instructions: text(true) };
}

test.each(["Auto", "Image"] as const)("a free turn sends what the free tier's model takes, not what %s does", async (picked) => {
  const { model, chat } = await ask(await longChat(), picked);

  expect(model).toBe("acme/small");
  expect(chat).toContain("which unit?");
  expect(chat).toContain("cut here");
  expect(chat.length).toBeLessThan(110_000);
});

test("on a paid plan, the second read keeps a file that is too big for a free one", async () => {
  const chatRow = await longChat();
  await chatRow.t.run(async (ctx) => {
    // Free as it is, with more room than the paid Fast that runs in its place.
    for (const model of await ctx.db.query("models").collect()) await ctx.db.delete(model._id);
    const message = (await ctx.db.query("messages").collect()).find(({ attachments }) => attachments);
    await ctx.db.patch(message!._id, { attachments: message!.attachments!.map((file) => ({ ...file, size: 2_000_000 })) });
  });
  customer = PAID;

  const { model, chat } = await ask(chatRow, "Fast");

  expect(model).toBe("moonshotai/kimi-k2.6");
  expect(chat).toContain("BEGIN ATTACHMENT: manual.txt");
});

test("a summary saved between the two reads comes with its messages", async () => {
  const chatRow = await longChat();
  const { t, threadId } = chatRow;
  onPlanCheck = async () => {
    await t.run(async (ctx) => {
      const [, firstReply] = await ctx.db.query("messages").collect();
      await ctx.db.patch(threadId as Id<"threads">, { compactionBoundary: firstReply!._id });
      await ctx.db.insert("threadCompaction", { threadId, summary: "Unit 4 sits on the north roof." });
    });
    onPlanCheck = async () => {};
  };

  const { chat, instructions } = await ask(chatRow);

  expect(chat).not.toContain("unit 4 is on the north roof");
  expect(instructions).toContain("Unit 4 sits on the north roof.");
});
