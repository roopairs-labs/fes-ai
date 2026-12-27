/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import { getCompanyOutput } from "../fes/schemas";
import schema from "../schema";
import { appendUserTurn } from "../turns";

/* A reply starts from what getRequestForStream hands it. That is a query, and
   Convex refuses a query's answer with half an emoji in it, so text it cuts to
   fit has to come out whole. The test database doesn't check answers. */

const modules = import.meta.glob("/convex/**/*.ts");
/** JSON writes a half by itself as an escape, and a whole emoji as it is. */
const HALF = /(?<!\\)(?:\\\\)*\\ud[89a-f]/;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function openChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const userId = "alice";
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId, title: "Breakfast", createdAt: Date.now(), updatedAt: Date.now() }),
  );
  /** Sends a message and gives back what its reply starts from. */
  const ask = async (content: string, attachments?: unknown) => {
    vi.setSystemTime(Date.now() + 1000);
    const turn = await t.run((ctx) =>
      appendUserTurn(ctx, {
        threadId,
        userId,
        content,
        attachments: attachments as never,
        mentions: undefined,
        skillMentions: undefined,
        options: { thinking: false, search: false, model: "Auto" },
        model: "Auto",
        userName: undefined,
        now: Date.now(),
      }),
    );
    const request = await t.query(internal.inference.getRequestForStream, { streamId: turn.streamId as never, userId });
    return { ...turn, request: JSON.stringify(request) };
  };
  return { t, ask };
}

test("a long attached file cut inside an emoji", async () => {
  const { ask } = await openChat();
  // The cut is at 12,000 characters, and every even length ends in half an emoji.
  const text = `a${"\u{1F373}".repeat(8_000)}`;

  const { request } = await ask("Sum this up", [{ id: "f", name: "menu.txt", size: text.length, type: "text/plain", text }]);

  expect(request).toContain("[truncated]");
  expect(request).not.toMatch(HALF);
});

test("a question after a company whose description is cut inside an emoji", async () => {
  const { t, ask } = await openChat();
  const { assistantId } = await ask("Tell me about United Service");
  // The cut is at 300 characters.
  const description = `${"a".repeat(299)}\u{1F373} and more`;
  const output = getCompanyOutput.parse({ company: { slug: "united-service", name: "United Service", description } });
  await t.mutation(internal.fes.phases.finalize, {
    assistantId,
    toolCallId: "call-1",
    kind: "fes_company",
    fes: { tool: "get_company", input: { slug: "united-service" }, output },
  });
  await t.run((ctx) => ctx.db.patch(assistantId, { content: "Here they are." }));
  await t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });

  const { request } = await ask("Where are they?");

  expect(request).toContain("About: aaa");
  expect(request).not.toMatch(HALF);
});
