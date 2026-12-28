/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { APPROVAL_TTL_MS, PENDING_TTL_MS } from "../agentApprovals";
import schema from "../schema";
import { mcpServerRevision } from "./binding";

/* When a card may go up, what pressing Approve needs, and what the approval
   then covers. Approve needs the chat's owner, a card that is still on its
   reply and less than a day old, and the chat, the app and the agent as they
   were when the card went up. An approval covers one tool, on one connection,
   for one person in one chat. */

const modules = import.meta.glob("/convex/**/*.ts");

const person = (name: string) => ({
  subject: name,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${name}`,
});
const alice = person("alice");
const bob = person("bob");

const recipe = {
  name: "Walk-in Watch",
  description: "Keeps an eye on the walk-in cooler.",
  instructions: "Help with walk-in cooler problems. Ask before acting.",
  tools: { builtin: [], integrations: ["Work Orders"] },
  skills: [],
  permissions: { mode: "ask_before_actions" as const },
  trigger: { kind: "chat" as const },
};

beforeEach(() => {
  // Approving can start the next reply. Its model call is scheduled, and with
  // fake timers it never runs.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function newBackend() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof newBackend>;

/** A work order app, with `who` signed in to it. */
async function addApp(t: T, who = alice, name = "Work Orders") {
  const serverId = await t.withIdentity(who).mutation(api.mcpServers.addServer, {
    name,
    url: "https://orders.example.com/mcp",
    authMode: "oauth",
  });
  return await t.run(async (ctx) => {
    await ctx.db.patch(serverId, {
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://orders.example.com/authorize",
        tokenEndpoint: "https://orders.example.com/token",
        connected: true,
      },
    });
    const serverRevision = await mcpServerRevision((await ctx.db.get(serverId))!);
    return { serverId, serverRevision };
  });
}

/** A chat of Alice's with the agent, and its reply so far. */
async function addChat(t: T, agentKey: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "alice",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
      agentId: agentKey,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "alice",
      role: "user",
      content: "Open a work order for the walk-in.",
      createdAt: now,
      updatedAt: now,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "alice",
      role: "assistant",
      content: "Approve the card and I'll open it.",
      createdAt: now + 1,
      updatedAt: now + 1,
      status: "complete",
      phases: [{ kind: "mcp", pending: true, contentOffset: 0 }],
    });
    return { threadId, assistantId };
  });
}

/** Alice's chat, about to ask whether it may create a work order. */
async function askingChat() {
  const t = newBackend();
  const asAlice = t.withIdentity(alice);
  const agentKey = await asAlice.mutation(api.agents.createAgent, recipe);
  const { threadId, assistantId } = await addChat(t, agentKey);
  const call = {
    userId: "alice",
    threadId,
    agentKey,
    ...(await addApp(t)),
    tool: "create_work_order",
    arguments: '{"site":"Main St","summary":"Walk-in at 50F"}',
  };
  return { t, asAlice, call, request: { ...call, integration: "Work Orders", assistantId } };
}
type AskingChat = Awaited<ReturnType<typeof askingChat>>;

function ask({ t, request }: AskingChat, changed: Partial<AskingChat["request"]> = {}) {
  return t.mutation(internal.agentApprovals.requestApproval, { ...request, ...changed });
}

/** The same chat with its card up. */
async function cardUp() {
  const chat = await askingChat();
  return { ...chat, approvalId: (await ask(chat)) as Id<"agentApprovals"> };
}
type Chat = Awaited<ReturnType<typeof cardUp>>;

function approve({ t, approvalId }: Chat, who = alice) {
  return t
    .withIdentity(who)
    .mutation(api.agentApprovals.decideApproval, { approvalId, decision: "approved" });
}

/** Whether the reply may make this call now. */
function use({ t, call, approvalId }: Chat, changed: Partial<Chat["call"]> = {}) {
  return t.mutation(internal.agentApprovals.consumeApproval, { ...call, approvalId, ...changed });
}

async function messagesIn({ t, call }: Chat) {
  return await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", call.threadId))
      .collect(),
  );
}

/** The message Approve sent, if it has. */
async function approvalMessage(chat: Chat) {
  return (await messagesIn(chat)).find((message) => message.approvalContinuation === chat.approvalId);
}

/** The approval's status, what its card says, and whether a reply started. */
async function outcomeOf(chat: Chat) {
  const [card] = (await messagesIn(chat))
    .flatMap((message) => message.phases ?? [])
    .flatMap((phase) =>
      phase.kind === "approval" && phase.approvalId === chat.approvalId ? [phase] : [],
    );
  return {
    status: (await chat.t.run((ctx) => ctx.db.get(chat.approvalId)))?.status,
    card: card?.outcome,
    started: (await approvalMessage(chat)) !== undefined,
  };
}

function turnAppOff({ asAlice, call }: AskingChat) {
  return asAlice.mutation(api.mcpServers.setServerEnabled, { id: call.serverId, enabled: false });
}

function moveApp({ asAlice, call }: AskingChat) {
  return asAlice.mutation(api.mcpServers.updateServer, {
    id: call.serverId,
    url: "https://orders.example.net/mcp",
  });
}

describe("a card", () => {
  type Change = (chat: AskingChat) => Promise<Partial<AskingChat["request"]> | null>;
  const wrong: [string, Change][] = [
    ["for an app that was turned off during the reply", turnAppOff],
    ["for an app that moved during the reply", moveApp],
    ["for someone else's app", ({ t }) => addApp(t, bob)],
    [
      "on a reply in another chat",
      async ({ t, call }) => ({ assistantId: (await addChat(t, call.agentKey)).assistantId }),
    ],
  ];
  test.each(wrong)("doesn't go up %s", async (_where, change) => {
    const chat = await askingChat();
    const changed = await change(chat);
    await expect(ask(chat, changed ?? {})).rejects.toThrow();
    expect(await chat.t.run((ctx) => ctx.db.query("agentApprovals").collect())).toEqual([]);
  });

  test("takes the place of the step that asked first, when a reply asks for two things", async () => {
    const chat = await askingChat();
    const { t, request } = chat;
    await t.run((ctx) =>
      ctx.db.patch(request.assistantId, {
        phases: [10, 20].map((contentOffset) => ({ kind: "mcp" as const, pending: true, contentOffset })),
      }),
    );
    const sites = ['{"site":"Main St"}', '{"site":"Oak Ave"}'];
    for (const site of sites) await ask(chat, { arguments: site });
    const reply = await t.run((ctx) => ctx.db.get(request.assistantId));
    expect(reply?.phases).toMatchObject([
      { kind: "approval", arguments: sites[0], contentOffset: 10 },
      { kind: "approval", arguments: sites[1], contentOffset: 20 },
    ]);
  });
});

describe("pressing Approve", () => {
  test("starts the reply that makes the call", async () => {
    const chat = await cardUp();
    expect(await approve(chat)).toMatchObject({ status: "approved" });
    expect(await outcomeOf(chat)).toEqual({ status: "approved", card: undefined, started: true });
  });

  test("only counts from the chat's owner", async () => {
    const chat = await cardUp();
    await expect(approve(chat, bob)).rejects.toThrow();
    expect(await outcomeOf(chat)).toEqual({ status: "pending", card: undefined, started: false });
  });

  test("does nothing in a tab still showing a card that another tab's Retry took away", async () => {
    const chat = await cardUp();
    await chat.asAlice.mutation(api.messages.resetAssistantMessage, {
      threadId: chat.call.threadId,
      messageId: chat.request.assistantId,
    });
    await expect(approve(chat)).rejects.toThrow();
    const { status, started } = await outcomeOf(chat);
    expect(status).not.toBe("approved");
    expect(started).toBe(false);
  });

  test("works for a day, then says the card expired", async () => {
    const inTime = await cardUp();
    vi.setSystemTime(Date.now() + PENDING_TTL_MS - 1000);
    expect(await approve(inTime)).toMatchObject({ status: "approved" });

    const late = await cardUp();
    vi.setSystemTime(Date.now() + PENDING_TTL_MS + 1000);
    expect(await approve(late)).toMatchObject({ status: "expired" });
    expect(await outcomeOf(late)).toEqual({ status: "revoked", card: "expired", started: false });
  });

  test("starts nothing after half an hour of waiting for another reply to end", async () => {
    const chat = await cardUp();
    const other = await chat.t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId: chat.call.threadId,
        userId: "alice",
        role: "assistant",
        content: "",
        createdAt: Date.now() + 2,
        updatedAt: Date.now() + 2,
        status: "streaming",
      }),
    );
    expect(await approve(chat)).toMatchObject({ status: "approved" });
    expect(await outcomeOf(chat)).toEqual({ status: "approved", card: undefined, started: false });

    vi.setSystemTime(Date.now() + APPROVAL_TTL_MS + 1000);
    await chat.t.mutation(internal.inference.setAssistantStatus, {
      assistantId: other,
      status: "complete",
    });
    expect(await outcomeOf(chat)).toEqual({ status: "revoked", card: "expired", started: false });
  });

  const changes: [string, (chat: Chat) => Promise<unknown>][] = [
    ["the app was turned off", turnAppOff],
    ["the app moved to another address", moveApp],
    [
      "the app was removed",
      ({ asAlice, call }) => asAlice.mutation(api.mcpServers.removeServer, { id: call.serverId }),
    ],
    [
      "Alice signed in to the app again",
      async ({ t, call: { serverId } }) => {
        const flowId = await t.run((ctx) =>
          ctx.db.insert("mcpOAuthFlows", {
            userId: "alice",
            serverId,
            state: "state-1",
            codeVerifier: "verifier",
            redirectUri: "https://fes-test.convex.site/mcp/oauth/callback",
            createdAt: Date.now(),
          }),
        );
        await t.mutation(internal.mcpOAuthFlow.completeOAuth, {
          flowId,
          serverId,
          accessTokenCipher: "another-account",
        });
      },
    ],
    [
      "Alice signed out of the app",
      ({ asAlice, call }) =>
        asAlice.mutation(api.mcpOAuthFlow.disconnectOAuth, { id: call.serverId }),
    ],
    [
      "the agent was edited",
      ({ asAlice, call }) =>
        asAlice.mutation(api.agents.updateAgent, {
          id: call.agentKey as Id<"agents">,
          ...recipe,
          instructions: "Open a work order for anything that beeps.",
        }),
    ],
    // The app cancels a card itself when its chat gets another agent, and never
    // lets the rest happen. Approve checks all the same.
    [
      "the chat has another agent",
      async ({ t, asAlice, call }) => {
        const agentId = await asAlice.mutation(api.agents.createAgent, recipe);
        await t.run((ctx) => ctx.db.patch(call.threadId, { agentId }));
      },
    ],
    [
      "the chat is incognito",
      ({ t, call }) => t.run((ctx) => ctx.db.patch(call.threadId, { incognito: true })),
    ],
    [
      "the chat is someone else's",
      ({ t, call }) => t.run((ctx) => ctx.db.patch(call.threadId, { userId: "bob" })),
    ],
    [
      "the app is someone else's",
      ({ t, call }) => t.run((ctx) => ctx.db.patch(call.serverId, { userId: "bob" })),
    ],
  ];
  test.each(changes)("says the request was cancelled once %s", async (_what, change) => {
    const chat = await cardUp();
    await change(chat);
    expect(await approve(chat)).toMatchObject({ status: "cancelled" });
    expect(await outcomeOf(chat)).toEqual({ status: "revoked", card: "cancelled", started: false });
  });
});

describe("an approval", () => {
  const others: [string, (chat: Chat) => Promise<Partial<Chat["call"]>>][] = [
    ["another tool", async () => ({ tool: "delete_work_order" })],
    ["another person", async () => ({ userId: "bob" })],
    [
      "another chat",
      async ({ t, call }) => ({ threadId: (await addChat(t, call.agentKey)).threadId }),
    ],
    ["another connection to the same address", ({ t }) => addApp(t, alice, "Work Orders 2")],
  ];
  test.each(others)("doesn't cover %s", async (_who, other) => {
    const chat = await cardUp();
    await approve(chat);
    expect(await use(chat, await other(chat))).toBeNull();
    expect(await use(chat)).toBe(chat.approvalId);
  });

  test("ends when its message is edited while the reply is running", async () => {
    const chat = await cardUp();
    await approve(chat);
    await chat.asAlice.mutation(api.messages.updateUserMessage, {
      threadId: chat.call.threadId,
      messageId: (await approvalMessage(chat))!._id,
      content: "Wait, not that one.",
    });
    expect(await use(chat)).toBeNull();
  });
});
