/// <reference types="vite/client" />
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "../agentKit/policy";
import schema from "../schema";

/* A shared chat in which the owner approves an action, all through the app's
   own functions. Is the tool or the app named to whoever opens the link? */

const modules = import.meta.glob("/convex/**/*.ts");
const who = (subject: string) => ({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
const TOOL = "TOOLWORD_send";
const APP = "APPWORD mail";
const ARGS = '{"to":"ARGWORD"}';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function approvedInSharedChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const chat = await t.run(async (ctx) => {
    const now = Date.now();
    const at = { createdAt: now, updatedAt: now };
    const serverId = await ctx.db.insert("mcpServers", { userId: "ann", name: APP, url: "https://x.test/mcp", enabled: true, ...at });
    const serverRevision = await mcpServerRevision((await ctx.db.get(serverId))!);
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Shared", ...at, shareId: "sharedchat01" });
    await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "Tell the supplier.", ...at });
    const streamId = await streams.createStream(ctx);
    const replyId = await ctx.db.insert("messages", {
      threadId, userId: "ann", role: "assistant", content: "I need your OK.", status: "streaming", streamId, phases: [],
      heartbeatAt: now, createdAt: now + 1, updatedAt: now + 1,
    });
    return { serverId, serverRevision, threadId, replyId, streamId: streamId as string };
  });
  const approvalId = await t.mutation(internal.agentApprovals.requestApproval, {
    userId: "ann", threadId: chat.threadId, assistantId: chat.replyId, streamId: chat.streamId, agentKey: PLAIN_CHAT_APPROVAL_KEY,
    serverId: chat.serverId, serverRevision: chat.serverRevision, integration: APP, tool: TOOL, arguments: ARGS,
  });
  if (typeof approvalId !== "string") throw new Error("No card went up.");
  await t.run((ctx) => ctx.db.patch(chat.replyId, { status: "complete" }));
  const answer = await t.withIdentity(who("ann")).mutation(api.agentApprovals.decideApproval, { approvalId, decision: "approved" });
  expect(answer).toEqual({ status: "approved" });
  const rows = (threadId: Id<"threads">) =>
    t.run((ctx) => ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect());
  const page = async (shareId: string) => JSON.stringify(await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview: true }));
  return { t, chat, rows, page };
}

test("the owner's chat has the line, and the page has the rest of the chat", async () => {
  const { chat, rows, page } = await approvedInSharedChat();
  const line = (await rows(chat.threadId)).find((row) => row.approvalContinuation);
  expect(line).toMatchObject({ role: "user", content: `Approved: Use “Toolword send” in ${APP}.` });
  expect(await page("sharedchat01")).toContain("I need your OK.");
});

test("the page never has what the action was given", async () => {
  const { page } = await approvedInSharedChat();
  expect(await page("sharedchat01")).not.toContain("ARGWORD");
});

test("the page names neither the tool nor the app", async () => {
  const { page } = await approvedInSharedChat();
  const text = (await page("sharedchat01")).toUpperCase();
  expect({ tool: text.includes("TOOLWORD"), app: text.includes("APPWORD") }).toEqual({ tool: false, app: false });
});

test("nor does the page of a chat saved with the old line", async () => {
  const { t, chat, rows, page } = await approvedInSharedChat();
  const line = (await rows(chat.threadId)).find((row) => row.approvalContinuation)!;
  await t.run((ctx) => ctx.db.patch(line._id, { content: `Approved. Go ahead and run "${TOOL}" on ${APP}.` }));
  expect((await page("sharedchat01")).toUpperCase()).not.toMatch(/TOOLWORD|APPWORD/);
});

test("words a person wrote stay on the page, over an approval too", async () => {
  const { t, chat, rows, page } = await approvedInSharedChat();
  const line = (await rows(chat.threadId)).find((row) => row.approvalContinuation)!;
  await t.run(async (ctx) => {
    await ctx.db.patch(line._id, { content: "Call them instead.", updatedAt: line.updatedAt + 1 });
    const at = { createdAt: line.createdAt + 9, updatedAt: line.createdAt + 9 };
    await ctx.db.insert("messages", { threadId: chat.threadId, userId: "ann", role: "user", content: "Approved: go with Bay Master.", typed: true, ...at });
  });
  expect(await page("sharedchat01")).toContain("Call them instead.");
  expect(await page("sharedchat01")).toContain("Approved: go with Bay Master.");
});

test("another person's copy names neither", async () => {
  const { t, rows } = await approvedInSharedChat();
  const { threadId } = await t.withIdentity(who("bob")).mutation(api.threads.forkSharedThread, { shareId: "sharedchat01" });
  const text = JSON.stringify(await rows(threadId)).toUpperCase();
  expect({ tool: text.includes("TOOLWORD"), app: text.includes("APPWORD") }).toEqual({ tool: false, app: false });
});

test("the page of a shared branch names neither", async () => {
  const { t, chat, rows, page } = await approvedInSharedChat();
  const line = (await rows(chat.threadId)).find((row) => row.approvalContinuation)!;
  const ann = t.withIdentity(who("ann"));
  const { threadId } = await ann.mutation(api.threads.branchThread, { threadId: chat.threadId, messageId: line._id });
  const { shareId } = await ann.mutation(api.threads.shareThread, { threadId });
  const text = (await page(shareId)).toUpperCase();
  expect({ tool: text.includes("TOOLWORD"), app: text.includes("APPWORD") }).toEqual({ tool: false, app: false });
});
