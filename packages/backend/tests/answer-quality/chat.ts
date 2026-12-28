import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";

import { convexTest } from "convex-test";

import { fixtureTransport } from "../../../connectors/test/fixture-transport";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";
import { MODEL_IDS } from "../../convex/inference/billing";
import schema from "../../convex/schema";
import { recordedGeocoder } from "./places";
import type { ExpectedCall, Turn } from "./questions";
import { DIRECTORY_URL, recordedDirectory, type DirectoryRequest } from "./recordings";
import { madeUpStore, STORE_SEARCH_URL } from "./stores";
import type { SavedResult } from "./toolbox";

/* Asks a question in the app itself. The message goes through the real chat
   turn (convex/inference/stream.ts) of someone on the Free plan, so the model
   gets the instructions, tools and history it gets live, and the reply goes
   through everything the app does to it before it is saved. FES Directory and
   the manufacturers answer from recordings, and the stores with made-up
   products. Only a request to the model can leave this process, and only
   through the `Model` passed in. */

/* ---- The model ------------------------------------------------------- */

type ToolCall = { id: string; function: { name: string; arguments: string } };
type Message = { role: string; content?: string | { text?: string }[] | null; tool_calls?: ToolCall[] };

/** What the app sends OpenRouter. */
export type ModelRequest = { model: string; stream?: boolean; messages: Message[]; tools?: { function: { name: string } }[] };
/** What comes back, read to the end. */
export type ModelResponse = { status: number; type: string; body: string };
export type Model = (request: ModelRequest, init: RequestInit) => Promise<ModelResponse>;

export type Lookup = { tool: string; args: Record<string, unknown> };

/** A model that makes these lookups, one at a time, then writes this reply. */
export const scripted =
  ({ calls = [], reply }: { calls?: (ExpectedCall | Lookup)[]; reply: string }): Model =>
  async ({ messages }) =>
    streamed(calls[messages.flatMap((message) => message.tool_calls ?? []).length] ?? reply);

/** One model answer in OpenRouter's stream format: words, or a tool call. */
export function streamed(answer: string | Lookup, cost = 0): ModelResponse {
  const isText = typeof answer === "string";
  const delta = isText
    ? { content: answer }
    : { tool_calls: [{ index: 0, id: crypto.randomUUID(), type: "function", function: { name: answer.tool, arguments: JSON.stringify(answer.args) } }] };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost };
  const chunks = [
    { delta: { role: "assistant", ...delta }, finish_reason: null },
    { delta: {}, finish_reason: isText ? "stop" : "tool_calls" },
  ].map((choice) => JSON.stringify({ id: "scripted", object: "chat.completion.chunk", created: 1, model: MODEL_IDS.Fast, choices: [{ index: 0, ...choice }], usage }));
  return { status: 200, type: "text/event-stream", body: [...chunks, "[DONE]"].map((data) => `data: ${data}\n\n`).join("") };
}

/* ---- The answer ------------------------------------------------------ */

export type Answer = {
  /** What the person reads: the reply, then any question asked in the form. */
  text: string;
  /** Every tool call the model made, in order. */
  lookups: Lookup[];
  /** What the lookups saved for the cards. */
  saved: SavedResult[];
  /** The chat and the results the model had in front of it. */
  read: string;
  /** Directory searches nobody has recorded. The model was told they failed. */
  unrecorded: DirectoryRequest[];
  /** Why there is no finished reply, when there isn't one. */
  problem?: string;
};

const textOf = ({ content }: Message): string => (typeof content === "string" ? content : (content ?? []).map(({ text }) => text ?? "").join("\n"));

function answerFrom(message: Doc<"messages">, requests: ModelRequest[], directory: DirectoryRequest[]): Answer {
  const messages = (requests.at(-1)?.messages ?? []).filter(({ role }) => role !== "system");
  const phases = message.phases ?? [];
  const asked = phases.flatMap((phase) => ("questions" in phase ? (phase.questions ?? []).map(({ prompt }) => prompt) : []));
  return {
    text: [message.content, ...asked].join("\n").trim(),
    lookups: messages.flatMap((sent) => sent.tool_calls ?? []).map((call) => ({ tool: call.function.name, args: JSON.parse(call.function.arguments || "{}") })),
    saved: phases.flatMap((phase) => ("fes" in phase && phase.fes ? [phase.fes as SavedResult] : [])),
    read: messages.map(textOf).join("\n"),
    unrecorded: directory.filter(({ answered, refused }) => !answered && !refused),
    ...(message.status === "complete" ? {} : { problem: `the app ended the reply as "${message.status}"` }),
  };
}

/* ---- The app --------------------------------------------------------- */

const ROOT = join(import.meta.dir, "../..");
const STREAMING = join(ROOT, "node_modules/@convex-dev/persistent-text-streaming/src/component");

const modulesIn = (dir: string, name: string) =>
  Object.fromEntries(
    [...new Bun.Glob("**/*.{ts,js}").scanSync(dir)]
      .filter((path) => !path.endsWith(".test.ts"))
      .map((path) => [`/${name}/${path}`, () => import(join(dir, path))]),
  );

/* Everything the app is told about where it runs. Like production it has no
   billing and no web search. The model key is made up: openrouter.ts adds the
   real one on the way out. */
const ENV = { FES_ACCESS_MODE: "public", FES_DIRECTORY_MCP_URL: DIRECTORY_URL, OPENROUTER_API_KEY: "not-a-key" };
const KEPT = ["HOME", "PATH", "TMPDIR"];
const PERSON = { subject: "pat", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|pat" };

type OpenTurn = { model: Model; requests: ModelRequest[]; directory: ReturnType<typeof recordedDirectory> };
/** The turn a request belongs to, so several chats can run at once. */
const openTurn = new AsyncLocalStorage<OpenTurn>();

const network = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const turn = openTurn.getStore();
  if (!turn) throw new Error(`${url.origin} was fetched outside a turn`);
  if (url.href === DIRECTORY_URL) return turn.directory.fetch(url, init);
  if (url.href === STORE_SEARCH_URL) return madeUpStore(String(init.body));
  if (url.host === "geocoding-api.open-meteo.com") return recordedGeocoder.fetch!(url.href);
  if (url.host !== "openrouter.ai") return fixtureTransport().transport(url.href, init);
  const request = JSON.parse(String(init.body)) as ModelRequest;
  // The chat's title is written by another model, and isn't graded.
  if (request.model !== MODEL_IDS.Fast) return new Response(null, { status: 400 });
  turn.requests.push(request);
  const { status, type, body } = await turn.model(request, init);
  return new Response(body, { status, headers: { "content-type": type } });
}) as typeof fetch;

export type App = {
  /** Plays the earlier turns as written, then lets the model answer. */
  ask: (question: { ask: string; before?: Turn[] }, model: Model) => Promise<Answer>;
  /** Gives the process its own network and environment back. */
  close: () => void;
};

/** Cuts the process off from the network until it is closed. */
export function openApp(): App {
  const before = { fetch: globalThis.fetch, env: { ...process.env } };
  const setEnv = (env: Record<string, string | undefined>) => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, env);
  };
  setEnv({ ...Object.fromEntries(KEPT.flatMap((name) => (before.env[name] ? [[name, before.env[name]]] : []))), ...ENV });
  globalThis.fetch = network;
  return {
    async ask({ ask, before: earlier = [] }, model) {
      const chat = await openChat();
      for (const turn of earlier) await chat.send(turn.ask, scripted(turn));
      return chat.send(ask, model);
    },
    close() {
      globalThis.fetch = before.fetch;
      setEnv(before.env);
    },
  };
}

/** Everyone who chats live is in a workspace, and a store search needs that. */
async function seat({ db }: Pick<MutationCtx, "db">) {
  const now = Date.now();
  const userId = PERSON.subject;
  const workspaceId = await db.insert("workspaces", { name: "Pat's Diner", ownerUserId: userId, createdAt: now, kind: "company" });
  await db.insert("memberships", { workspaceId, userId, email: "pat@example.test", role: "owner", status: "active", createdAt: now, updatedAt: now });
}

async function openChat() {
  const t = convexTest(schema, modulesIn(join(ROOT, "convex"), "convex"));
  const streaming = await import(join(STREAMING, "schema.ts"));
  t.registerComponent("persistentTextStreaming", streaming.default, modulesIn(STREAMING, "component"));
  const person = t.withIdentity(PERSON);
  await t.run(seat);
  let threadId: Id<"threads"> | undefined;
  return {
    send(content: string, model: Model): Promise<Answer> {
      const turn: OpenTurn = { model, requests: [], directory: recordedDirectory() };
      return openTurn.run(turn, async () => {
        const { assistantId } = await person.mutation(api.messages.sendUserMessage, { content, typed: true, ...(threadId ? { threadId } : {}) });
        await t.finishAllScheduledFunctions(() => {});
        const message = (await t.run((ctx) => ctx.db.get(assistantId as Id<"messages">)))!;
        threadId = message.threadId;
        return answerFrom(message, turn.requests, turn.directory.requests);
      });
    },
  };
}
