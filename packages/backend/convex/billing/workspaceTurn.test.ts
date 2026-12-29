/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { addBillingSeat, seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const subject = "sender";
const issuer = "https://test.fes.ai";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-placeholder");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test.each([true, false])(
  "a queued reply keeps its payer at enqueue (billing configured: %s); a retry takes the new seat",
  async (configuredAtEnqueue) => {
    const t = convexTest(schema, modules);
    streaming.register(t);
    const asSender = t.withIdentity({ subject, issuer, tokenIdentifier: `${issuer}|${subject}` });
    const { firstWorkspace, firstSeat, secondWorkspace } = await t.run(async (ctx) => {
      const firstWorkspace = await seedBillingWorkspace(ctx, "first-owner");
      const secondWorkspace = await seedBillingWorkspace(ctx, "second-owner");
      const firstSeat = await addBillingSeat(ctx, subject, firstWorkspace);
      return { firstWorkspace, firstSeat, secondWorkspace };
    });
    const { threadId, assistantId } = await asSender.mutation(api.messages.sendUserMessage, { content: "The cooler is warm." });
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.billingWorkspaceId).toBe(firstWorkspace);

    if (!configuredAtEnqueue) vi.stubEnv("FES_WORKSPACE_BILLING", "off");
    const queued = await asSender.mutation(api.messageQueue.enqueue, { threadId, content: "Now check the coil." });
    expect(queued.sentNow).toBe(false);
    const queuedPayer = configuredAtEnqueue ? firstWorkspace : undefined;
    expect((await t.run((ctx) => ctx.db.get(queued.queuedId)))?.billingWorkspaceId).toBe(queuedPayer);

    vi.stubEnv("FES_WORKSPACE_BILLING", "on");
    await t.run(async (ctx) => {
      await ctx.db.patch(firstSeat, { status: "removed" });
      await addBillingSeat(ctx, subject, secondWorkspace);
    });
    await asSender.mutation(api.messages.updateAssistantMessage, { threadId, messageId: assistantId, status: "stopped" });
    expect(await t.run((ctx) => ctx.db.get(queued.queuedId))).toBeNull();
    const reply = await t.run((ctx) => ctx.db
      .query("messages")
      .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "assistant"))
      .order("desc")
      .first());
    expect(reply).not.toBeNull();
    expect(reply?._id).not.toBe(assistantId);
    expect(reply?.billingWorkspaceId).toBe(queuedPayer);

    await asSender.mutation(api.messages.updateAssistantMessage, { threadId, messageId: reply!._id, status: "stopped" });
    const retried = await asSender.mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply!._id });
    expect(retried.streamId).not.toBe(reply?.streamId);
    expect((await t.run((ctx) => ctx.db.get(reply!._id)))?.billingWorkspaceId).toBe(secondWorkspace);
  },
);
