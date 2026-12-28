import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";

import { components, internal } from "../../../convex/_generated/api";
import type { Doc, Id, TableNames } from "../../../convex/_generated/dataModel";
import { mcpServerRevision } from "../../../convex/agentKit/binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "../../../convex/agentKit/policy";
import { PEOPLE, type Backend, type PersonName } from "./backend";
import { mark } from "./cases";
import type { World } from "./world";

/* Rows the focused cases need beyond the seeded world, for any person. */

export type Chat = {
  threadId: Id<"threads">;
  promptId: Id<"messages">;
  replyId: Id<"messages">;
  /** The reply's stream, holding its text as a finished turn leaves it. */
  streamId: string;
  /** When the prompt was written. The reply is one millisecond later. */
  at: number;
};

export type ChatSeed = {
  thread?: Partial<Doc<"threads">>;
  prompt?: Partial<Doc<"messages">>;
  reply?: Partial<Doc<"messages">>;
};

/** A sealed body, as a tab sends one. */
export const SEALED = "wlk1.aXY.c2VhbGVk";
export const ATTEMPT = "attempt-1";

/** A key envelope the server only ever stores. It protects nothing here. */
export const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

/** A locked chat whose messages are all sealed. */
export const LOCKED: ChatSeed = {
  thread: { lock: LOCK, lockedTitle: SEALED, title: "Locked chat" },
  prompt: { content: SEALED, sealed: true },
  reply: { content: SEALED, sealed: true },
};

/** A locked chat whose reply is still being written. */
export const ANSWERING: ChatSeed = {
  ...LOCKED,
  reply: { content: "", status: "streaming", model: "Fast", heartbeatAt: Date.now(), lockedAttemptId: ATTEMPT },
};

const streams = new PersistentTextStreaming(components.persistentTextStreaming);

/** One chat of `person`'s: a prompt and the finished reply to it, with markers in both. */
export async function seedChat(t: Backend, person: PersonName, seed: ChatSeed = {}): Promise<Chat> {
  return await t.run(async (ctx) => {
    const at = Date.now() - 60_000;
    const userId = PEOPLE[person].subject;
    const text = mark("messages.reply");
    const streamId = await streams.createStream(ctx as never);
    await ctx.runMutation(components.persistentTextStreaming.lib.addChunk, { streamId, text, final: true });
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: mark("threads.title"),
      titleStatus: "ready",
      createdAt: at,
      updatedAt: at,
      ...seed.thread,
    });
    const message = { threadId, userId };
    const promptId = await ctx.db.insert("messages", {
      ...message,
      role: "user",
      content: mark("messages.prompt"),
      createdAt: at,
      updatedAt: at,
      ...seed.prompt,
    });
    const replyId = await ctx.db.insert("messages", {
      ...message,
      role: "assistant",
      content: text,
      status: "complete",
      phases: [],
      streamId,
      createdAt: at + 1,
      updatedAt: at + 1,
      ...seed.reply,
    });
    return { threadId, promptId, replyId, streamId, at };
  });
}

/** Every message of a chat, sealed the way a tab sends them. */
export async function sealedBodies(t: Backend, threadId: Id<"threads">) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
  return rows.map((row) => ({ messageId: row._id, content: SEALED, updatedAt: row.updatedAt }));
}

/** A row like the seeded victim's one in `table`, owned by `person`. */
export async function copyFor<T extends TableNames>(
  t: Backend,
  world: World,
  table: T,
  person: PersonName,
  fields: Record<string, unknown> = {},
): Promise<Id<T>> {
  return await t.run(async (ctx) => {
    const seeded = await ctx.db.get(world.rows[table] as Id<T>);
    const { _id, _creationTime, ...row } = seeded as Record<string, unknown>;
    return await ctx.db.insert(table, { ...row, userId: PEOPLE[person].subject, ...fields } as never);
  });
}

/** An integration of `person`'s, connected through Composio unless `fields` says otherwise. */
export async function seedServer(t: Backend, person: PersonName, fields: Partial<Doc<"mcpServers">> = {}) {
  return await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: PEOPLE[person].subject,
      name: "Books",
      url: "https://backend.composio.dev/tool_router/trs_1/mcp",
      enabled: true,
      authMode: "headers",
      headers: [],
      composio: { toolkit: "books", status: "connected", sessionId: "trs_1" },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...fields,
    }),
  );
}

/** A finished visual in one of `person`'s chats. */
export async function seedVisual(
  t: Backend,
  person: PersonName,
  threadId: Id<"threads">,
  fields: Partial<Doc<"htmlArtifacts">> = {},
) {
  return await t.run(async (ctx) =>
    ctx.db.insert("htmlArtifacts", {
      threadId,
      userId: PEOPLE[person].subject,
      kind: "full",
      runtime: "react",
      title: mark("htmlArtifacts.title"),
      contentId: await ctx.db.insert("htmlArtifactContents", { content: mark("htmlArtifactContents.content") }),
      hasContent: true,
      status: "complete",
      updatedAt: Date.now(),
      ...fields,
    }),
  );
}

/** What a turn passes to raise an approval card for one call by `person`. */
export async function approvalArgs(t: Backend, person: PersonName) {
  const { threadId, replyId: assistantId } = await seedChat(t, person);
  const serverId = await seedServer(t, person);
  const server = await t.run((ctx) => ctx.db.get(serverId));
  return {
    userId: PEOPLE[person].subject,
    threadId,
    assistantId,
    agentKey: PLAIN_CHAT_APPROVAL_KEY,
    serverId,
    serverRevision: await mcpServerRevision(server!),
    integration: "Books",
    tool: "create_invoice",
    arguments: JSON.stringify({ amount: 40 }),
  };
}

/** A card waiting for `person`'s answer. */
export async function raiseCard(t: Backend, person: PersonName) {
  const args = await approvalArgs(t, person);
  const approvalId = await t.mutation(internal.agentApprovals.requestApproval, args);
  if (typeof approvalId === "object") throw new Error(`No card was raised: ${approvalId.noCard}`);
  return { ...args, approvalId };
}
