/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { MODEL_IDS } from "../inference/billing";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* A locked chat is sealed, so its tab sends the history to the model itself.
   In a chat continued from one another person shared, the server tells the tab
   which messages are theirs, and quotes those to the model. */

const modules = import.meta.glob("/convex/**/*.ts");
const ANN = { subject: "ann", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|ann" };
const SHARE_ID = "sharedchat01";
const SEALED = "wlk1.aXY.c2VhbGVk";
/** The chat as Ann's tab opens it: Gus's two messages, then hers. */
const OPENED = [
  "Why is our walk-in cooler warm?",
  "A dirty condenser coil is the usual cause.",
  "Which part do I clean first?",
];

/** What the server tells Ann's tab about a message. */
type Row = { id: Id<"messages">; role: "user" | "assistant"; updatedAt: number; fromSharedChat?: boolean };

async function sharedChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const keyCipher = await encryptSecret("sk-or-" + "test-user-key", "modelKeys");
  await t.run(async (ctx) => {
    const now = Date.now() - 60_000;
    await ctx.db.insert("userModelKeys", { userId: "ann", provider: "openrouter", keyCipher, last4: "-key", status: "valid", createdAt: now });
    await ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: now });
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Warm cooler", shareId: SHARE_ID, createdAt: now, updatedAt: now });
    const row = { threadId, userId: "gus", updatedAt: now };
    await ctx.db.insert("messages", { ...row, role: "user", content: OPENED[0]!, createdAt: now + 1 });
    await ctx.db.insert("messages", { ...row, role: "assistant", content: OPENED[1]!, status: "complete", createdAt: now + 2 });
  });
  return t;
}

/** Answers every model request with "Start with the fins." and keeps its messages. */
function fakeModel() {
  const requests: { role: string; content: string | { text?: string }[] }[][] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).messages);
    const chunk = { id: "gen-1", model: MODEL_IDS.Fast, choices: [{ index: 0, delta: { role: "assistant", content: "Start with the fins." }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  return requests;
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("AUTUMN_SECRET_KEY", "");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a locked chat's turn quotes the messages another person wrote", async () => {
  const ann = (await sharedChat()).withIdentity(ANN);
  const { threadId } = await ann.mutation(api.threads.forkSharedThread, { shareId: SHARE_ID });
  const rows = async () => {
    const { page } = await ann.query(api.messages.listPage, { threadId, paginationOpts: { numItems: 10, cursor: null } });
    return page.reverse() as Row[];
  };
  await ann.mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" },
    lockedTitle: SEALED,
    bodies: (await rows()).map(({ id, updatedAt }) => ({ messageId: id, updatedAt, content: SEALED })),
  });
  const { assistantId, attemptId } = await ann.mutation(api.lockedThreads.sendLockedMessage, {
    threadId,
    content: SEALED,
    model: "Fast",
    thinking: false,
    attempts: true,
  });

  // Everything above the reply Ann is waiting for.
  const history = (await rows()).slice(0, -1);
  expect(history.map(({ fromSharedChat }) => fromSharedChat ?? false)).toEqual([true, true, false]);

  const requests = fakeModel();
  const response = await ann.fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId,
      assistantId,
      attemptId,
      model: "Fast",
      thinking: false,
      messages: history.map(({ role, fromSharedChat }, index) => ({
        role,
        content: OPENED[index],
        ...(fromSharedChat ? { fromSharedChat } : {}),
      })),
    }),
  });
  expect(await response.text()).toContain("Start with the fins.");

  const [turn, ...rest] = requests[0]!.filter(({ role }) => role !== "system");
  expect(rest).toEqual([]);
  const text = [turn!.content].flat().map((part) => (typeof part === "string" ? part : part.text)).join("\n");
  const [quote] = text.match(/<shared_chat>[\s\S]*<\/shared_chat>/)!;
  expect(quote).toContain(OPENED[0]);
  expect(quote).toContain(OPENED[1]);
  expect(text.replace(quote, "").trim()).toBe(OPENED[2]!);
});
