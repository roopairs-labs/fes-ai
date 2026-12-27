/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, components } from "../_generated/api";
import schema from "../schema";
import type { MessagePhase } from "../validators";

/* What Stop itself saves: the text that was on screen, as far as the tab that
   pressed it can say, and no picture that was still being painted. What the
   turn behind the reply tries afterwards is in stopStaysStopped.test.ts. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const ON_SCREEN = "Check the condenser fan.";
const WRITTEN = `${ON_SCREEN} Then clean the coil.`;

/** A reply of Bob's that is still being written: WRITTEN has arrived so far. */
async function running(phases: MessagePhase[] = []) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const streams = components.persistentTextStreaming.lib;
  const streamId = await t.mutation(streams.createStream, {});
  await t.mutation(streams.addChunk, { streamId, text: WRITTEN, final: false });
  const now = Date.now();
  const { threadId, messageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Cooler", createdAt: now, updatedAt: now });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      status: "streaming",
      streamId,
      phases,
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, messageId };
  });
  const reply = async () => (await t.run((ctx) => ctx.db.get(messageId)))!;
  /** What each version of the app sends when Stop is pressed. */
  const stop = async (sends: { streamId?: string; content?: string }) => {
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, { threadId, messageId, status: "stopped", ...sends });
    return await reply();
  };
  return { streamId, reply, stop };
}

describe("the text a stopped reply keeps", () => {
  test.each([
    ["what the tab had on screen", ON_SCREEN],
    ["nothing, when nothing had been shown yet", ""],
  ])("is %s", async (_name, content) => {
    const { streamId, stop } = await running();
    expect(await stop({ streamId, content })).toMatchObject({ status: "stopped", content });
  });

  test.each([
    ["a tab that hasn't loaded the reply", (streamId: string) => ({ streamId })],
    ["a tab opened before Stop named its run", () => ({ content: ON_SCREEN })],
    ["an app that sends no text", () => ({})],
  ])("is everything written so far for %s", async (_name, sends) => {
    const { streamId, stop } = await running();
    expect(await stop(sends(streamId))).toMatchObject({ status: "stopped", content: WRITTEN });
  });
});

test("a Stop pressed on the run before Try again leaves the new run alone", async () => {
  const { reply, stop } = await running();
  const before = await reply();
  expect(await stop({ streamId: "the run before", content: ON_SCREEN })).toEqual(before);
});

test("Stop takes off a picture that is still being painted, and no other card", async () => {
  const painted: MessagePhase = { kind: "image", prompt: "a cooler", count: 1, images: ["https://files.test/cooler.png"], ok: true };
  const searched: MessagePhase = { kind: "search", sources: 2, query: "warm walk-in" };
  const { streamId, stop } = await running([painted, { kind: "image", prompt: "a coil", pending: true }, searched]);
  expect((await stop({ streamId, content: ON_SCREEN })).phases).toEqual([painted, searched]);
});
