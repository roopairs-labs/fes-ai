/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { COMPACTION_MODEL_ID } from "../compaction";
import schema from "../schema";

/* A chat can hold more than its model is sent. What is left out is summarized
   after a reply, so the model still knows about it. Whatever a summary skips
   is gone for the model, so where it ends matters. */

const modules = import.meta.glob("/convex/**/*.ts");
const ANN = { subject: "ann", tokenIdentifier: "test|ann" };
/** Tokens. What was typed and answered in three of the turns below fits. */
const ROOM = 24_000;

type Row = Partial<Doc<"messages">> & Pick<Doc<"messages">, "role" | "content">;
type Asked = { model: string; stream?: boolean; messages: { role: string; content: string | { text: string }[] }[] };

/** What the summary model was asked, one entry a request. */
let asked: { rules: string; prompt: string }[] = [];
let answer = async (): Promise<Response> => summaryReply();

function summaryReply(): Response {
  return Response.json({
    id: "gen-1",
    model: "test/model",
    choices: [{ index: 0, message: { role: "assistant", content: `summary ${asked.length}` }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.001 },
  });
}

/** The reply of a whole turn, which streams. */
function chatReply(): Response {
  const parts = [
    { choices: [{ index: 0, delta: { role: "assistant", content: "Noted." }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const events = parts.map((part) => `data: ${JSON.stringify({ id: "gen-2", object: "chat.completion.chunk", created: 1, model: "test/model", ...part })}\n\n`);
  return new Response(`${events.join("")}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

beforeEach(() => {
  asked = [];
  answer = async () => summaryReply();
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    const { model, stream, messages } = JSON.parse(String(init?.body)) as Asked;
    if (stream) return chatReply();
    expect(model).toBe(COMPACTION_MODEL_ID);
    const [rules, prompt] = messages.map(({ content }) =>
      typeof content === "string" ? content : content.map(({ text }) => text).join(""),
    );
    asked.push({ rules: rules!, prompt: prompt! });
    return await answer();
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const file = (name: string, text: string) => ({ id: name, name, size: text.length, type: "text/plain", text });
/** A little over 20,000 tokens, 96,000 characters. */
const manual = (n: number) => file(`manual-${n}.txt`, `This is manual ${n}. ${words(4_000)}`);
const question = (content: string, ...attachments: ReturnType<typeof file>[]): Row => ({ role: "user", content, attachments });
const reply = (content: string): Row => ({ role: "assistant", content, status: "complete" });
/** About 5 tokens each. */
const words = (count: number) => "check the fan motor and ".repeat(count);
/** Questions with a manual each, and replies of about 5,000 tokens. */
const turns = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => [question(`question ${i + 1}.`, manual(i + 1)), reply(`answer ${i + 1}. ${words(1_000)}`)]).flat();
/** Questions of this many characters, with short replies. */
const typed = (count: number, chars: number): Row[] =>
  Array.from({ length: count }, (_, i) => [question(`question ${i + 1}. ${words(chars / 24)}`), reply(`answer ${i + 1}.`)]).flat();

/** Ann's chat. Each message comes a millisecond after the one before it. */
async function chat(rows: Row[], thread: Partial<Doc<"threads">> = {}) {
  const t = convexTest({ schema, modules, transactionLimits: true });
  streaming.register(t);
  const from = Date.now() - 60_000;
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId: "ann", title: "Walk-in", titleStatus: "ready", createdAt: from, updatedAt: from, ...thread }),
  );
  const ids: Id<"messages">[] = [];
  // One write each: a mutation has a size limit of its own.
  for (const [i, row] of rows.entries()) {
    ids.push(await t.run((ctx) => ctx.db.insert("messages", { threadId, userId: "ann", createdAt: from + i, updatedAt: from + i, ...row })));
  }

  /** What runs after a reply, before the summary itself. */
  const afterReply = (room?: number) => t.mutation(internal.compaction.maybeScheduleCompaction, { threadId, customerId: "ann", room });
  /** Runs the summary, and not the check five minutes later that ends a dead one. */
  const finish = async () => {
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
  };
  const row = () => t.run((ctx) => ctx.db.get(threadId));
  return {
    t,
    threadId,
    ids,
    afterReply,
    finish,
    /** Both, one after the other. */
    summarize: async (room = ROOM) => {
      const started = await afterReply(room);
      await finish();
      return started;
    },
    add: async (...more: Row[]) => {
      const at = Date.now();
      for (const [i, message] of more.entries()) {
        await t.run((ctx) => ctx.db.insert("messages", { threadId, userId: "ann", createdAt: at + i, updatedAt: at + i, ...message }));
      }
    },
    /** Which message the summary ends at, counted from 0. */
    end: async () => ids.indexOf((await row())?.compactionBoundary as Id<"messages">),
    status: async () => (await row())?.compactionStatus,
    /** What the model gets for a new question. */
    ask: async () => {
      const { streamId } = await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, { threadId, content: "and now?" });
      return await t.query(internal.inference.getRequestForStream, { streamId, userId: "ann", room: ROOM });
    },
  };
}

describe("the part of a chat its model isn't sent", () => {
  test("is summarized up to its last reply, and the next turn goes on from there", async () => {
    const { summarize, end, ask } = await chat(turns(5));

    expect(await summarize()).toEqual({ scheduled: true });

    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toContain("question 2.");
    expect(asked[0]!.prompt).not.toContain("question 3.");
    expect(await end()).toBe(3);
    const { compactionSummary, messages } = await ask();
    expect(compactionSummary).toBe("summary 1");
    expect(JSON.stringify(messages)).toMatch(/question 3\..*answer 5\..*and now\?/s);
  });

  test("is known after a whole turn, by how much that turn's model takes", async () => {
    const { t, threadId, end } = await chat(turns(5));
    await t.run((ctx) =>
      ctx.db.insert("models", {
        slug: "acme/small",
        displayName: "Small",
        company: "Acme",
        modelName: "Small",
        tier: "Fast",
        enabled: true,
        capabilities: { vision: false, files: false, audio: false, reasoning: false, tools: true, imageOutput: false, contextLength: 37_000 },
        createdAt: 1,
        updatedAt: 1,
      }),
    );

    // Picked Heavy, but someone with no key of their own runs on Free.
    await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, { threadId, content: "and now?", options: { model: "Max", search: false, thinking: false } });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));

    expect(asked).toHaveLength(1);
    expect(await end()).toBe(3);
  });

  test("isn't summarized before it holds 20,000 tokens", async () => {
    const { summarize } = await chat([question("Hello."), reply("Hi."), question(`Hear me out. ${words(600)}`), reply("Go on."), ...turns(3)]);
    expect(await summarize()).toEqual({ scheduled: false });
  });

  test("counts what was typed and answered in it too, not only files", async () => {
    const { summarize, end } = await chat(turns(9).map((row) => ({ ...row, attachments: [] })));
    await summarize();
    expect(await end()).toBe(11);
  });

  test("takes in the reply to a question that is left out", async () => {
    // What is sent starts at answer 2, because question 2 is long.
    const { summarize, end } = await chat([...turns(1), question(`question 2. ${words(4_000)}`), reply("answer 2."), ...turns(3)]);
    await summarize();
    expect(asked[0]!.prompt).toMatch(/question 2\..*answer 2\./s);
    expect(await end()).toBe(3);
  });

  test("isn't summarized when nothing says how much is sent", async () => {
    const { afterReply } = await chat(turns(5));
    expect(await afterReply()).toEqual({ scheduled: false });
  });

  test("is empty while only files give way, because what was typed with them still goes", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => [question(`question ${i + 1}.`, manual(i + 1)), reply(`answer ${i + 1}.`)]).flat();
    const { summarize } = await chat(rows);
    expect(await summarize()).toEqual({ scheduled: false });
  });

  test.each([
    ["locked", { lock: { version: 1, salt: "salt", iterations: 1, passwordWrapped: "iv.key", recoveryWrapped: "iv.key" } }],
    ["incognito", { incognito: true }],
  ])("is never summarized in a chat that is %s", async (_kind, thread) => {
    const { summarize, status } = await chat(turns(5), thread);
    expect(await summarize()).toEqual({ scheduled: false });
    expect(await status()).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("is summarized in steps when it's more than one read can take, with nothing skipped", async () => {
    const at = Date.now() - 30_000;
    const long = Array.from({ length: 20 }, (_, i) => [question(`question ${i + 1}.`, file(`manual-${i + 1}.txt`, words(41_000))), reply(`answer ${i + 1}.`)])
      .flat()
      // The first step can't end at answer 8: question 9 came at the same moment.
      .map((row, i) => ({ ...row, createdAt: at + (i > 15 ? i - 1 : i) }));
    const { summarize, end } = await chat(long);

    while ((await summarize()).scheduled) expect(asked.length).toBeLessThan(5);

    // The newest 8 manuals fit in one read, so the first 12 turns are summarized.
    expect(await end()).toBe(23);
    const covered = asked.flatMap(({ prompt }) => [...prompt.matchAll(/question (\d+)\./g)].map((match) => Number(match[1])));
    expect(covered).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.at(-1)!.prompt).toContain(`Prior summary:\nsummary ${asked.length - 1}`);
  });
});

describe("a chat with 100,000 tokens of text", () => {
  test("is still summarized whole", async () => {
    const { summarize, end } = await chat(typed(5, 96_000));
    await summarize();
    expect(await end()).toBe(9);
  });

  test("is summarized in steps when it's more than the summary model takes", async () => {
    const { summarize, end } = await chat(typed(8, 480_000));
    await summarize();
    expect(await end()).toBe(9);
    await summarize();
    expect(await end()).toBe(15);
  });
});

describe("what a summary reads of a file", () => {
  test("its name and how it starts", async () => {
    const { summarize } = await chat(turns(5));
    await summarize();

    const [{ rules, prompt }] = asked as [{ rules: string; prompt: string }];
    expect(prompt).toContain("manual-1.txt");
    expect(prompt).toContain("This is manual 1.");
    expect(prompt).toContain("only the start of this file is given");
    // Two files of 96,000 characters each went in, and two replies of 24,000.
    expect(prompt.length).toBeLessThan(100_000);
    expect(rules).toContain("attached again");
  });

  test("only its name when it holds no text", async () => {
    const photo = { id: "photo", name: "nameplate.jpg", size: 1, type: "image/jpeg" };
    const { summarize } = await chat([{ role: "user", content: "What unit is this?", attachments: [photo] }, reply("A walk-in cooler."), ...turns(4)]);
    await summarize();
    expect(asked[0]!.prompt).toContain("What unit is this?\n\n[Attachment omitted: nameplate.jpg");
  });

  // The two put the emojis one character apart, so a cut by length splits one.
  test.each(["", "x"])("never half an emoji, which Convex refuses (after %j)", async (start) => {
    const { summarize } = await chat([question("Read this.", file("log.txt", start + "🔧".repeat(25_000))), reply("Read it."), ...turns(4)]);
    await summarize();
    expect(asked[0]!.prompt).toContain("🔧");
    // JSON writes half of one as an escape, and a whole one as it is.
    expect(JSON.stringify(asked[0]!.prompt)).not.toMatch(/\\ud[89a-f]/);
  });
});

describe("a summary of that part loses no message", () => {
  // The two replies are written side by side, and their times can be the same.
  test.each([0, 1])("when two questions were sent at the same moment (replies %i ms apart)", async (apart) => {
    const at = Date.now() - 30_000;
    const { summarize, end } = await chat([
      ...typed(4, 480_000),
      { ...question("question A."), createdAt: at },
      { ...question("question B."), createdAt: at },
      { ...reply(`answer A. ${words(20_000)}`), createdAt: at + 1 },
      { ...reply(`answer B. ${words(25_000)}`), createdAt: at + 1 + apart },
    ]);

    // One summary has no room for the second reply. It ends before both
    // questions, never between their replies.
    await summarize();
    expect(await end()).toBe(7);

    await summarize();
    expect(asked[1]!.prompt).toMatch(/question A\..*question B\..*answer A\..*answer B\./s);
    expect(await end()).toBe(11);
  });

  test("when a question was never answered", async () => {
    const { summarize, end } = await chat([...turns(2), question(`Hello? ${words(600)}`), ...turns(3)]);
    await summarize();
    // At the reply before it, where the line in the chat belongs.
    expect(await end()).toBe(3);
  });

  test("when an older reply is being written again", async () => {
    const rows = turns(6);
    rows[3] = { ...rows[3]!, content: "", status: "streaming" };
    const { summarize, end } = await chat(rows);

    await summarize();

    expect(asked[0]!.prompt).not.toContain("question 2.");
    expect(await end()).toBe(1);
  });

  test("when the chat is rolled back past the reply it should end at", async () => {
    const { t, threadId, ids, afterReply, finish, end, status } = await chat(turns(6));
    await t.run(async (ctx) => {
      await ctx.db.patch(threadId, { compactionBoundary: ids[1] });
      await ctx.db.insert("threadCompaction", { threadId, summary: "the first turn" });
    });
    await afterReply(ROOM);
    expect(await status()).toBe("compacting");

    await t.withIdentity(ANN).mutation(api.threads.rollbackToMessage, { threadId, messageId: ids[3]! });
    await finish();

    expect(asked).toEqual([]);
    expect(await end()).toBe(1);
    expect(await status()).toBe("ready");
  });

  test("when a reply in it is retried while the summary is written", async () => {
    const { t, threadId, ids, afterReply, finish, status } = await chat(turns(5));
    answer = async () => {
      await t.withIdentity(ANN).mutation(api.messages.resetAssistantMessage, { threadId, messageId: ids[1]! });
      return summaryReply();
    };
    await afterReply(ROOM);
    await finish();

    expect(asked).toHaveLength(1);
    expect(await status()).toBe("idle");
    expect(await t.run((ctx) => ctx.db.query("threadCompaction").collect())).toEqual([]);
  });
});

describe("the next summary", () => {
  test("waits for 20,000 more tokens after one that failed", async () => {
    const { summarize, add, status } = await chat(turns(5));
    answer = async () => new Response("no", { status: 400 });
    expect(await summarize()).toEqual({ scheduled: true });
    expect(await status()).toBe("idle");

    answer = async () => summaryReply();
    await add(question("Which fuse?"), reply("F2."));
    expect(await summarize()).toEqual({ scheduled: false });

    vi.advanceTimersByTime(1_000);
    await add(...turns(1));
    expect(await summarize()).toEqual({ scheduled: true });
    expect(await status()).toBe("ready");
  });

  test("doesn't wait after one that worked", async () => {
    const { summarize, end } = await chat(turns(6));
    await summarize();
    expect(await end()).toBe(5);

    // A model that takes less was picked for the next message.
    expect(await summarize(ROOM / 2)).toEqual({ scheduled: true });
    expect(await end()).toBeGreaterThan(5);
  });
});
