/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* A chat with Gmail connected, run end to end with a stand-in model. Sending a
   message starts the real reply (runAssistantTurn), which goes through the
   real gateway, approval gate and ledger. Only fetch is replaced: `model`
   answers for OpenRouter, and a fake Gmail keeps what it was asked to send.
   Any other address fails the test. */

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const OPENROUTER = "https://openrouter.ai/api/v1";
const GMAIL_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const SEND = "GMAIL_SEND_EMAIL";
/** Gmail's other tools here. It marks the one that lists emails as read-only. */
export const DRAFT = "GMAIL_CREATE_EMAIL_DRAFT";
export const LIST = "GMAIL_FETCH_EMAILS";
const TOOLS = [
  { name: SEND, inputSchema: { type: "object" } },
  { name: DRAFT, inputSchema: { type: "object" } },
  { name: LIST, inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
];
const PNG = "iVBORw0KGgo=";

/** One request to the model: all it was told, and what its calls in this
 *  reply have answered so far. */
export type Asked = { told: string; results: string[] };
/** Words, or what to call: an email to send, or any tool. Both take their
 *  arguments as JSON. `ours` is one of FES AI's own tools, such as createChart,
 *  and an input that is text is sent as it is, for a call that breaks off. */
export type Answer = string | (string | { tool: string; args: string } | { ours: string; input: object | string })[];

/** An email's arguments, in the order the approval stores them. */
export const email = (subject: string) => JSON.stringify({ subject, to: "ops@acme.test" });

/** What the chat's record says about each email, as the model reads it. */
export function record(told: string) {
  const line = /asked to run "GMAIL_SEND_EMAIL" on Gmail with arguments (\{.*?\}); (.*)/g;
  return [...told.matchAll(line)].map(([, args, status]) => ({ email: args, status }));
}

/** What the reply an approval started is told about the call we made for it. */
export function approvedAction(told: string) {
  const block = /<approved_action>\n.*? with arguments (\{.*?\})\. .*\n([\s\S]*?)\n<\/approved_action>/.exec(told);
  return block ? { email: block[1]!, result: block[2]! } : undefined;
}

/** A model that makes no call of its own and goes by what it is told. */
export const obeysTheRecord = ({ told }: Asked): Answer =>
  approvedAction(told) ? "Done." : "What should the email say?";

/** A model that makes these calls in every reply. */
export const alwaysSends =
  (...calls: Exclude<Answer, string>) =>
  ({ results }: Asked): Answer =>
    results.length > 0 ? "Done." : calls;

/** An approval card, as the page gets it. */
export type Card = {
  kind: string;
  approvalId?: string;
  tool?: string;
  arguments?: string;
  decision?: string;
  outcome?: string;
  answeredError?: boolean;
  reason?: string;
  repeat?: boolean;
};

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
      : "";

function streamed(answer: Answer, pieces = Infinity, gap = 0): Response {
  const chunk = (choice: object) =>
    `data: ${JSON.stringify({ id: "gen-1", model: "test/model", choices: [{ index: 0, ...choice }] })}\n\n`;
  const inPieces = (text: string) =>
    Number.isFinite(pieces) ? (text.match(new RegExp(`[^]{1,${pieces}}`, "g")) ?? []) : [text];
  const deltas =
    typeof answer === "string"
      ? inPieces(answer).map((content) => ({ content }))
      : answer.flatMap<object>((call, index) => {
          if (typeof call !== "string" && "ours" in call) {
            const start = { index, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: call.ours, arguments: "" } };
            const rest = inPieces(typeof call.input === "string" ? call.input : JSON.stringify(call.input)).map((piece) => ({ index, function: { arguments: piece } }));
            return [start, ...rest].map((part) => ({ tool_calls: [part] }));
          }
          const { tool, args } = typeof call === "string" ? { tool: SEND, args: call } : call;
          const callArguments = JSON.stringify({ integration: "Gmail", tool, arguments: args });
          return {
            tool_calls: [
              {
                index,
                id: `call_${crypto.randomUUID()}`,
                type: "function",
                function: { name: "mcp_call_tool", arguments: callArguments },
              },
            ],
          };
        });
  const events = [
    ...deltas.map((delta) => chunk({ delta: { role: "assistant", ...delta }, finish_reason: null })),
    chunk({ delta: {}, finish_reason: typeof answer === "string" ? "stop" : "tool_calls" }),
    "data: [DONE]\n\n",
  ];
  const slowly = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const event = events.shift();
      if (!event) return controller.close();
      await new Promise((resolve) => setTimeout(resolve, gap));
      controller.enqueue(new TextEncoder().encode(event));
    },
  });
  return new Response(gap ? slowly : events.join(""), { headers: { "content-type": "text/event-stream" } });
}

export async function gmailChat(options: { agent?: boolean; ownKey?: boolean } = {}) {
  vi.stubEnv("OPENROUTER_API_KEY", "test-only-placeholder");
  vi.stubEnv("COMPOSIO_API_KEY", "test-only-placeholder");
  // Loaded here, not at the top: Bun's tests import every file in convex/, and
  // both of these need Vite.
  const { default: streaming } = await import("@convex-dev/persistent-text-streaming/test");
  const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
  streaming.register(t);
  const as = t.withIdentity(alice);

  const agentId = options.agent
    ? await as.mutation(api.agents.createAgent, {
        name: "Walk-in Watch",
        instructions: "Help with walk-in cooler problems. Ask before acting.",
        tools: { builtin: [], integrations: ["Gmail"] },
        skills: [],
        permissions: { mode: "ask_before_actions" },
        trigger: { kind: "chat" },
      })
    : undefined;
  // With their own key, the model a person picks is the one that runs.
  if (options.ownKey) {
    vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
    const keyCipher = await encryptSecret("test-only-placeholder", "modelKeys");
    await t.run((ctx) =>
      ctx.db.insert("userModelKeys", {
        userId: "alice",
        provider: "openrouter",
        keyCipher,
        last4: "lder",
        status: "valid",
        verifiedAt: Date.now(),
        createdAt: Date.now(),
      }),
    );
  }
  const { threadId, serverId } = await t.run(async (ctx) => {
    const now = Date.now();
    return {
      threadId: await ctx.db.insert("threads", {
        userId: "alice",
        title: "Walk-in cooler",
        titleStatus: "ready",
        createdAt: now,
        updatedAt: now,
        ...(agentId ? { agentId } : {}),
      }),
      serverId: await ctx.db.insert("mcpServers", {
        userId: "alice",
        name: "Gmail",
        url: GMAIL_URL,
        composio: { toolkit: "gmail", status: "connected" },
        enabled: true,
        createdAt: now,
        updatedAt: now,
      }),
    };
  });

  /** Every reply, and whatever it starts, has finished. */
  const settled = async () => {
    const running = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).some(
          ({ state, scheduledTime }) =>
            (state.kind === "pending" || state.kind === "inProgress") &&
            scheduledTime <= Date.now() + 1_000,
        ),
      );
    while (await running()) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  const cards = async () => {
    const messages = await as.query(api.messages.listForThread, { threadId: chat.threadId });
    return (messages as { phases?: Card[] }[])
      .flatMap((message) => message.phases ?? [])
      .filter((phase) => phase.kind === "approval");
  };
  const press = (decision: "approved" | "denied") => async (card: Card) =>
    await as.mutation(api.agentApprovals.decideApproval, {
      approvalId: card.approvalId as Id<"agentApprovals">,
      decision,
    });

  const chat = {
    t,
    as,
    /** The chat everything below is about. Change it to move to a branch. */
    threadId,
    serverId,
    settled,
    cards,
    /** The chat's messages, oldest first. */
    messages: () =>
      t.run((ctx) =>
        ctx.db
          .query("messages")
          .withIndex("by_thread_created_at", (q) => q.eq("threadId", chat.threadId))
          .collect(),
      ),
    /** What the model answers. Reassign it for the next reply. */
    model: (() => "Done.") as (asked: Asked) => Answer | Promise<Answer>,
    /** How many characters of a reply the model sends at a time. All at once
     *  when left out. */
    pieces: undefined as number | undefined,
    /** How many milliseconds pass between those pieces. */
    gap: undefined as number | undefined,
    /** The emails Gmail was asked to send. */
    sent: [] as string[],
    /** Every call Gmail got, whatever came of it. */
    calls: [] as { tool: string; args: string }[],
    /** What the model was told when it had to answer in one piece: to write a
     *  summary, or a reply that came back empty. */
    toldAtOnce: [] as string[],
    /** What goes wrong with the next call: Gmail turns it down and does nothing,
     *  or does it and its answer is lost. */
    trouble: undefined as "error" | "no answer" | undefined,
    /** Runs once, while Gmail is busy with the next call. */
    meanwhile: undefined as (() => Promise<unknown>) | undefined,
    /** The prompts the image model was given. */
    painted: [] as string[],
    say: async (content: string) => {
      await as.mutation(api.messages.sendUserMessage, { threadId: chat.threadId, content });
      await settled();
    },
    /** The cards with Approve and Deny on them. */
    openCards: async () => (await cards()).filter((card) => !card.decision && !card.outcome),
    /** Press Approve, and let what it starts finish. */
    approve: async (card: Card) => {
      const answer = await press("approved")(card);
      await settled();
      return answer;
    },
    pressApprove: press("approved"),
    /** Gmail was signed in to again: a new account on a new session. */
    reconnect: () =>
      t.run((ctx) =>
        ctx.db.patch(serverId, {
          composio: {
            toolkit: "gmail",
            status: "connected",
            connectedAccountId: "ca_2",
            pinnedAccountId: "ca_2",
            sessionId: "trs_2",
          },
        }),
      ),
    pause: () => as.mutation(api.mcpServers.setServerEnabled, { id: serverId, enabled: false }),
  };

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (url === `${OPENROUTER}/images`) {
      chat.painted.push(body.prompt);
      return Response.json({ data: [{ b64_json: PNG, media_type: "image/png" }], usage: { cost: 0 } });
    }
    if (url === `${OPENROUTER}/chat/completions`) {
      const messages = body.messages as { role: string; content: unknown }[];
      // A summary of the chat, which only keeps the gist.
      if (!body.stream) {
        chat.toldAtOnce.push(messages.map((message) => textOf(message.content)).join("\n"));
        return Response.json({
          id: "gen-1",
          model: "test/model",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "The walk-in is warm. An email to ops was discussed." },
            },
          ],
        });
      }
      const lastUser = messages.findLastIndex((message) => message.role === "user");
      const results = messages.slice(lastUser).filter((message) => message.role === "tool");
      return streamed(
        await chat.model({
          told: messages.map((message) => textOf(message.content)).join("\n"),
          results: results.map((message) => textOf(message.content)),
        }),
        chat.pieces,
        chat.gap,
      );
    }
    if (url !== GMAIL_URL) throw new Error(`Unexpected request to ${url}`);
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "tools/list") return reply({ tools: TOOLS });
    if (body.method === "tools/call") {
      const { trouble, meanwhile } = chat;
      chat.calls.push({ tool: body.params.name, args: JSON.stringify(body.params.arguments) });
      chat.trouble = undefined;
      chat.meanwhile = undefined;
      await meanwhile?.();
      if (trouble === "error") {
        return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "mailbox full" } });
      }
      if (body.params.name === SEND) chat.sent.push(JSON.stringify(body.params.arguments));
      if (trouble === "no answer") return new Response("bad gateway", { status: 502 });
      return reply({ content: [{ type: "text", text: "email sent" }] });
    }
    return new Response(null, { status: 202 });
  });
  return chat;
}
export type Chat = Awaited<ReturnType<typeof gmailChat>>;

/** Runs `act` while the approved call is on its way. FES AI first asks Gmail for
 *  its tools ("before the approval is used"), then uses the approval, and only
 *  then opens the connection that carries the call. An `act` that throws takes
 *  that connection down. */
export function onTheWay(when: "before the approval is used" | "before the call leaves", act: () => Promise<unknown>) {
  const gmail = globalThis.fetch;
  let left = when === "before the approval is used" ? 1 : 2;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(init?.body ?? "").includes('"initialize"')) {
      left -= 1;
      if (left === 0) await act();
    }
    return await gmail(input, init);
  });
}
