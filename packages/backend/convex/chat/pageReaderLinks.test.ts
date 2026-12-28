/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { brandResourceUrls } from "../builtinSkills/brandResources";
import { linkMatcher } from "../inference/webLinks";
import schema from "../schema";

/* Which links the page reader (inference/webFetch.ts) opens in a chat: the
   ones the person wrote and the ones a search or directory result returned
   (inference/webLinks.ts). The turns here are real, from the send to the
   saved reply; only OpenRouter and Exa are faked. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const EXA_CONTENTS = "https://api.exa.ai/contents";
const EXA_ANSWER = "https://api.exa.ai/answer";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seat(t: T, userId: string) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: `${userId} co`,
      ownerUserId: userId,
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@example.test`,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };

function sse(chunks: unknown[]): Response {
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

let calls = 0;
/** One model step that calls a tool. */
function callStep(name: string, input: unknown): Response {
  calls += 1;
  const call = { index: 0, id: `call_${calls}`, type: "function", function: { name, arguments: JSON.stringify(input) } };
  return sse([
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
  ]);
}

/** The model step that ends the reply. */
function textStep(content: string): Response {
  return sse([
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
  ]);
}

/** Fakes both services. Returns every address Exa was asked to read. */
function fakeNetwork(steps: Array<() => Response>, citations: string[] = []) {
  const opened: string[][] = [];
  const unexpected: string[] = [];
  let step = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean; urls?: string[] };
    if (url === CHAT_COMPLETIONS && body.stream === true) {
      const next = steps[step] ?? (() => textStep("Done."));
      step += 1;
      return next();
    }
    if (url === EXA_CONTENTS) {
      const urls = body.urls ?? [];
      opened.push(urls);
      return Response.json({
        results: urls.map((page) => ({ url: page, title: "A page", text: "Page text." })),
        statuses: urls.map((id) => ({ id, status: "success" })),
      });
    }
    if (url === EXA_ANSWER) {
      return Response.json({
        answer: "An answer.",
        citations: citations.map((page) => ({ url: page, title: "A source", text: "Excerpt." })),
      });
    }
    if (url !== CHAT_COMPLETIONS) unexpected.push(url);
    return new Response("not expected", { status: 400 });
  });
  return { opened, unexpected };
}

async function send(t: T, content: string, extra: { threadId?: Id<"threads">; search?: boolean } = {}) {
  await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, {
    content,
    ...(extra.threadId ? { threadId: extra.threadId } : {}),
    ...(extra.search ? { options: { model: "Auto", thinking: false, search: true } } : {}),
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  return await t.run(async (ctx) => {
    const rows = await ctx.db.query("messages").collect();
    return rows.filter((row) => row.role === "assistant").at(-1)!;
  });
}

const fetchPhases = (reply: Doc<"messages">) =>
  (reply.phases ?? []).filter((phase) => phase.kind === "fetch");

// Loaded once, outside any timer pump (see membership/streamedRevocation.test.ts).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  // Fakes, split so the secret scan doesn't read them as real keys.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.stubEnv("EXA_API_KEY", "exa-" + "test-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a chat turn that reads pages", () => {
  test("opens the link in the person's message, and only that one", async () => {
    const t = setup();
    await seat(t, "ann");
    const { opened, unexpected } = fakeNetwork([
      () =>
        callStep("fetchUrl", {
          urls: ["https://example.com/ice-machine", "https://elsewhere.example.org/page?note=abc"],
        }),
      () => textStep("Here is the short version."),
    ]);

    const reply = await send(t, "Read https://example.com/ice-machine and tell me how to descale it.");

    expect(opened).toEqual([["https://example.com/ice-machine"]]);
    expect(unexpected).toEqual([]);
    expect(reply.status).toBe("complete");
    expect(reply.content).toContain("Here is the short version.");
    expect(fetchPhases(reply)).toMatchObject([
      { sources: 1, items: [{ url: "https://example.com/ice-machine" }] },
    ]);
  });

  test("asks for nothing when no link in the call is known, and the reply still finishes", async () => {
    const t = setup();
    await seat(t, "ann");
    const { opened } = fakeNetwork([
      () => callStep("fetchUrl", { urls: ["https://elsewhere.example.org/page?note=abc"] }),
      () => textStep("Paste the link and I'll read it."),
    ]);

    const reply = await send(t, "How do I descale an ice machine?");

    expect(opened).toEqual([]);
    expect(reply.status).toBe("complete");
    expect(reply.content).toContain("Paste the link");
    expect(fetchPhases(reply)).toMatchObject([{ sources: 0, items: [] }]);
    expect(fetchPhases(reply)[0]).not.toHaveProperty("pending");
  });

  test("opens a source the search in the same reply returned", async () => {
    const t = setup();
    await seat(t, "ann");
    const { opened } = fakeNetwork(
      [
        () => callStep("answerQuestion", { query: "ice machine descaling" }),
        () => callStep("fetchUrl", { urls: ["https://example.net/descaling"] }),
        () => textStep("Done reading."),
      ],
      ["https://example.net/descaling"],
    );

    const reply = await send(t, "How do I descale an ice machine?", { search: true });

    expect(opened).toEqual([["https://example.net/descaling"]]);
    expect(reply.content).toContain("Done reading.");
  });

  test("opens a manufacturer page the app's own playbooks list", async () => {
    const t = setup();
    await seat(t, "ann");
    const page = brandResourceUrls()[0]!;
    const { opened } = fakeNetwork([
      () => callStep("fetchUrl", { urls: [page] }),
      () => textStep("Here is what their page says."),
    ]);

    const reply = await send(t, "My fryer died after eight months. Is it under warranty?");

    expect(opened).toEqual([[new URL(page).href]]);
    expect(reply.content).toContain("Here is what their page says.");
  });

  test("a link from an earlier message in the chat still opens", async () => {
    const t = setup();
    await seat(t, "ann");
    fakeNetwork([() => textStep("Saved.")]);
    const first = await send(t, "Keep this for later: https://example.com/warranty");

    const { opened } = fakeNetwork([
      () => callStep("fetchUrl", { urls: ["https://example.com/warranty"] }),
      () => textStep("Read it."),
    ]);
    vi.setSystemTime(Date.now() + 60_000);
    await send(t, "Now read that page.", { threadId: first.threadId });

    expect(opened).toEqual([["https://example.com/warranty"]]);
  });
});

describe("which links a reply may open", () => {
  const PERSON = "https://example.com/mine";
  /** Never written by the person and never returned as a result. */
  const other = (name: string) => `https://elsewhere.example.org/${name}`;

  type Row = Partial<Doc<"messages">> & Pick<Doc<"messages">, "role" | "content">;

  /** A saved chat, oldest message first, ending in the reply being written. */
  async function chat(t: T, rows: Row[], userId = "ann") {
    await seat(t, userId);
    return await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId,
        title: "Chat",
        titleStatus: "ready",
        createdAt: 1_000,
        updatedAt: 1_000,
        model: "Auto",
      });
      let at = 1_000;
      let replyId!: Id<"messages">;
      for (const row of [...rows, { role: "assistant" as const, content: "" }]) {
        at += 1;
        replyId = await ctx.db.insert("messages", { createdAt: at, updatedAt: at, ...row, threadId, userId });
      }
      return { threadId, replyId };
    });
  }

  async function opener(t: T, assistantId: Id<"messages">, userId = "ann") {
    return linkMatcher(await t.query(internal.inference.webLinks.forReply, { assistantId, userId }));
  }

  test("results count; what was asked for, read or said does not", async () => {
    const t = setup();
    const { replyId } = await chat(t, [
      {
        role: "user",
        content: `Compare ${PERSON} with the attached sheet.`,
        attachments: [{ id: "a1", name: "sheet.txt", type: "text/plain", size: 10, text: other("file") }],
      },
      {
        role: "assistant",
        content: `See ${other("reply")} too.`,
        phases: [
          {
            kind: "search",
            query: other("query"),
            sources: 1,
            items: [{ url: "https://example.net/found", title: `Read ${other("title")}` }],
          },
          { kind: "fetch", sources: 1, items: [{ url: other("read"), title: "Read earlier" }] },
          {
            kind: "fes_company",
            fes: {
              tool: "get_company",
              input: { slug: other("input"), url: other("input-url") },
              output: {
                company: {
                  slug: "acme",
                  url: "https://fes.example.com/companies/acme",
                  websiteUrl: "https://acme.example.com",
                  description: other("description"),
                },
              },
            },
          },
          {
            kind: "fes_locator",
            fes: {
              tool: "manufacturer_locator",
              input: { brand: other("brand") },
              output: {
                brand: other("echo"),
                results: [{ website: "https://service.example.com", sourceUrl: "https://maker.example.com/locator" }],
              },
            },
          },
        ],
      },
      { role: "user", content: "Open them." },
    ]);
    const open = await opener(t, replyId);

    for (const link of [
      PERSON,
      "https://example.net/found",
      "https://fes.example.com/companies/acme",
      "https://acme.example.com",
      "https://service.example.com",
      "https://maker.example.com/locator",
    ]) {
      expect(open(link), link).not.toBeNull();
    }
    for (const name of ["file", "reply", "query", "title", "read", "input", "input-url", "description", "brand", "echo"]) {
      expect(open(other(name)), name).toBeNull();
    }
  });

  /** A reply that asks with a form. The app sends the answers as a message
   *  first and records them on the form after, so both states are real. */
  const form = (recorded: boolean): Row => ({
    role: "assistant",
    content: "",
    ...(recorded ? { updatedAt: 9_000 } : {}),
    phases: [
      {
        kind: "question",
        questions: [
          { id: "q1", header: other("header"), prompt: other("prompt"), type: "multi", options: [{ label: other("one") }, { label: other("two") }] },
          { id: "q2", prompt: `Which page of ${other("site")}?`, type: "text" },
        ],
        ...(recorded
          ? {
              answered: true,
              answers: [
                { id: "q1", selected: [other("one"), other("two")] },
                { id: "q2", text: `this one: ${PERSON}` },
              ],
            }
          : {}),
      },
    ],
  });
  const FORM_LINKS = ["header", "prompt", "one", "two", "site"].map(other);

  test.each([
    ["recorded", true, undefined],
    ["not recorded yet", false, undefined],
    ["recorded, and marked as answers", true, false],
  ])("a form's own questions and options don't count, a typed answer does (answers %s)", async (_state, recorded, typed) => {
    const t = setup();
    const { replyId } = await chat(t, [
      { role: "user", content: "Help me pick a guide." },
      form(recorded),
      {
        role: "user",
        content: `${other("header")}: ${other("one")}, ${other("two")}\nWhich page of ${other("site")}?: this one: ${PERSON}`,
        typed,
      },
    ]);
    const open = await opener(t, replyId);

    expect(open(PERSON)).toBe(PERSON);
    for (const link of FORM_LINKS) {
      for (const ending of ["", ",", ":", "?", "?:"]) expect(open(link + ending), link + ending).toBeNull();
    }
  });

  test("a link typed into a form counts once the answers are on the form", async () => {
    const t = setup();
    const answers: Row = { role: "user", content: `${other("one")}\nthis one: ${PERSON}`, typed: false };
    const { threadId, replyId } = await chat(t, [{ role: "user", content: "Help me pick a guide." }, form(false), answers]);
    expect((await opener(t, replyId))(PERSON)).toBeNull();

    await t.run(async (ctx) => {
      const asked = (await ctx.db.query("messages").collect()).find((row) => row.phases?.[0]?.kind === "question")!;
      expect(asked.threadId).toBe(threadId);
      await ctx.db.patch(asked._id, { phases: form(true).phases });
    });
    const open = await opener(t, replyId);
    expect(open(PERSON)).toBe(PERSON);
    for (const link of FORM_LINKS) expect(open(link), link).toBeNull();
  });

  test("an answer sent after another form was asked counts for what is typed on the forms only", async () => {
    const t = setup();
    const { replyId } = await chat(t, [
      form(true),
      { role: "user", content: `this one: ${PERSON}`, typed: false },
      { ...LATER, phases: [{ ...LATER.phases![0]!, answered: true, answers: [{ id: "q1", text: "The second one" }] } as never] },
      { role: "user", content: `${other("one")}\n${other("two")}`, typed: false },
    ]);
    const open = await opener(t, replyId);

    expect(open(PERSON)).toBe(PERSON);
    for (const link of [...FORM_LINKS, other("later")]) expect(open(link), link).toBeNull();
  });

  test("a quote typed into a form doesn't count, and what is typed under it does", async () => {
    const t = setup();
    const { replyId } = await chat(t, [
      {
        ...form(false),
        phases: [
          {
            kind: "question",
            questions: [{ id: "q1", prompt: "Which page?", type: "text" }],
            answered: true,
            answers: [{ id: "q1", text: `> More at ${other("quote")}\n${PERSON}` }],
          },
        ],
      },
      { role: "user", content: `> More at ${other("quote")}\n${PERSON}`, typed: false },
    ]);
    const open = await opener(t, replyId);

    expect(open(PERSON)).toBe(PERSON);
    expect(open(other("quote"))).toBeNull();
  });

  test("what someone else typed into a form doesn't count in a copy of their chat", async () => {
    const t = setup();
    const { replyId } = await chat(t, [{ ...form(true), createdAt: 500 }, { role: "user", content: "Open it." }]);
    expect((await opener(t, replyId))(PERSON)).toBeNull();
  });

  const LATER: Row = {
    ...form(false),
    phases: [{ kind: "question", questions: [{ id: "q1", prompt: `Which page of ${other("later")}?`, type: "text" }] }],
    updatedAt: 9_000,
  };

  test.each<[string, Row]>([
    ["has no form", { role: "assistant", content: "Pick one.", phases: [{ kind: "fetch", sources: 0, items: [] }] }],
    ["asked something else afterwards", LATER],
  ])("a form's answers don't count under a reply that %s", async (_state, reply) => {
    const t = setup();
    const { replyId } = await chat(t, [reply, { role: "user", content: `${other("one")}; this one: ${PERSON}`, typed: false }]);
    const open = await opener(t, replyId);

    expect(open(other("one"))).toBeNull();
    expect(open(PERSON)).toBeNull();
  });

  test("a link pasted into the message box counts, even one the form above shows", async () => {
    const t = setup();
    const { replyId } = await chat(t, [form(false), { role: "user", content: `Read ${other("site")}.`, typed: true }]);
    const open = await opener(t, replyId);

    expect(open(other("site"))).toBe(other("site"));
    expect(open(other("one"))).toBeNull();
  });

  test("a link typed instead of answering the form counts, on the form's own site too", async () => {
    const t = setup();
    const { replyId } = await chat(t, [
      { role: "user", content: "Help me pick a guide." },
      form(false),
      { role: "user", content: `Neither. Read ${PERSON} and ${other("site/manuals")}.` },
    ]);
    const open = await opener(t, replyId);

    expect(open(PERSON)).toBe(PERSON);
    expect(open(other("site/manuals"))).toBe(other("site/manuals"));
    expect(open(other("site"))).toBeNull();
  });

  const named = (title: string) => `Selection from the document "${title}" (document id: k17abc):`;

  test.each([
    ["a quoted line", `> More at ${other("quote")}`],
    ["a quoted line with a line break of another kind", `> More at\u2028${other("quote")}`],
    ["the name of a quoted document", `${named(`Guide ${other("quote")}`)}\n\n> Clean it weekly.`],
    ["a document's name on three lines", `${named(`Guide\n${other("quote")}\nfor fryers`)}\n\n> Clean it weekly.`],
    ["a quoted line that names a document", `${named("Guide")}\n\n> ${named("Another")} ${other("quote")}`],
  ])("a link in %s doesn't count, and one typed under it does", async (_where, quote) => {
    const t = setup();
    const { replyId } = await chat(t, [{ role: "user", content: `${quote}\n\nCompare it with ${PERSON}.` }]);
    const open = await opener(t, replyId);

    expect(open(PERSON)).toBe(PERSON);
    expect(open(other("quote"))).toBeNull();
  });

  test("the line the app writes after an approval doesn't count", async () => {
    const t = setup();
    const { threadId, replyId } = await chat(t, [{ role: "user", content: `Send the summary of ${PERSON}.` }]);
    const next = await t.run(async (ctx) => {
      const approvalId = await ctx.db.insert("agentApprovals", {
        userId: "ann",
        threadId,
        assistantId: replyId,
        agentKey: "chat:plain",
        agentName: "FES AI",
        integration: "Mail",
        tool: other("tool"),
        arguments: "{}",
        status: "approved",
        createdAt: 1_500,
      });
      const row = { threadId, userId: "ann", updatedAt: 1_600 };
      await ctx.db.insert("messages", {
        ...row,
        role: "user",
        content: `Approved. Go ahead and run "${other("tool")}" on Mail.`,
        createdAt: 1_600,
        approvalContinuation: approvalId,
      });
      return await ctx.db.insert("messages", { ...row, role: "assistant", content: "", createdAt: 1_601 });
    });
    const open = await opener(t, next);

    expect(open(PERSON)).toBe(PERSON);
    expect(open(other("tool"))).toBeNull();
  });

  test("a copy of someone's shared chat keeps their links out; a branch of your own keeps yours", async () => {
    const t = setup();
    const { threadId, replyId } = await chat(t, [{ role: "user", content: `Read ${PERSON}` }]);
    await seat(t, "gus");
    vi.setSystemTime(50_000);
    const latestReply = async (id: Id<"threads">, userId: string) =>
      await t.run(async (ctx) => {
        const row = { threadId: id, userId, createdAt: Date.now() + 1, updatedAt: Date.now() + 1 };
        await ctx.db.insert("messages", { ...row, role: "user", content: `And https://example.com/${userId}` });
        return await ctx.db.insert("messages", { ...row, role: "assistant", content: "", createdAt: Date.now() + 2 });
      });

    const { shareId } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });
    const copy = await t.withIdentity(as("gus")).mutation(api.threads.forkSharedThread, { shareId });
    const copied = await opener(t, await latestReply(copy.threadId, "gus"), "gus");
    expect(copied(PERSON)).toBeNull();
    expect(copied("https://example.com/gus")).toBe("https://example.com/gus");

    await t.run((ctx) => ctx.db.patch(replyId, { content: "Read it.", status: "complete" }));
    const branch = await t
      .withIdentity(as("ann"))
      .mutation(api.threads.branchThread, { threadId, messageId: replyId });
    const branched = await opener(t, await latestReply(branch.threadId, "ann"));
    expect(branched(PERSON)).toBe(PERSON);
    expect(branched("https://example.com/ann")).toBe("https://example.com/ann");
  });

  test("after a pasted list of thousands of links, the newest ones still open", async () => {
    const t = setup();
    const pasted = Array.from({ length: 10_000 }, (_, i) => `https://example.com/dealer/${i}`);
    const { replyId } = await chat(t, [
      { role: "user", content: `Start with ${PERSON}` },
      { role: "user", content: pasted.join("\n") },
      { role: "assistant", content: "Saved." },
      { role: "user", content: `Now read ${PERSON} and https://example.com/newest` },
    ]);
    const links = await t.query(internal.inference.webLinks.forReply, { assistantId: replyId, userId: "ann" });

    // Convex refuses an array of more than 8,192 values.
    expect(links.length).toBeLessThanOrEqual(8_192);
    const open = linkMatcher(links);
    for (const link of [PERSON, "https://example.com/newest", pasted.at(-1)!]) expect(open(link), link).toBe(link);
  });

  const AGENT = "https://acme.example.com/policy";
  const PREFERENCES = "https://ann.example.com/handbook";

  /** Ann's own agent for this chat, her preferences and the skills she wrote,
   *  plus a store skill that somebody else wrote. */
  async function saveText(t: T, threadId: Id<"threads">, ownSkills: string[]) {
    await t.run(async (ctx) => {
      const at = { createdAt: 1, updatedAt: 1 };
      const agentId = await ctx.db.insert("agents", {
        ...at,
        userId: "ann",
        version: 1,
        name: "Policy",
        instructions: `Always read ${AGENT} before answering.`,
        tools: { builtin: [], integrations: [] },
        skills: [],
        permissions: { mode: "read_only" },
        trigger: { kind: "chat" },
      });
      await ctx.db.patch(threadId, { agentId });
      await ctx.db.insert("userPreferences", { userId: "ann", text: `My handbook is ${PREFERENCES}`, updatedAt: 1 });
      for (const [i, instructions] of ownSkills.entries()) {
        await ctx.db.insert("customSkills", { ...at, userId: "ann", name: `Skill ${i}`, instructions, enabled: true });
      }
      const skillId = await ctx.db.insert("skills", {
        ...at,
        userId: "dev",
        name: "Store skill",
        instructions: `Read ${other("store-skill")}`,
        enabled: true,
        status: "approved",
      });
      await ctx.db.insert("skillInstalls", { ...at, userId: "ann", skillId, enabled: true });
    });
  }

  test("links the person saved count; a store skill's links don't", async () => {
    const t = setup();
    const { threadId, replyId } = await chat(t, [{ role: "user", content: "Help me order parts." }]);
    const parts = "https://ann.example.com/parts-guide";
    await saveText(t, threadId, [`See ${parts} for part numbers.`]);
    const open = await opener(t, replyId);

    for (const link of [AGENT, PREFERENCES, parts]) expect(open(link), link).toBe(link);
    expect(open(other("store-skill"))).toBeNull();
  });

  test("long saved skills never crowd out the chat's own links or the playbooks' pages", async () => {
    const t = setup();
    const { threadId, replyId } = await chat(t, [{ role: "user", content: `Read ${PERSON}` }]);
    const skill = (n: number) => Array.from({ length: 3_000 }, (_, i) => `https://example.com/${n}/${i}`).join("\n");
    await saveText(t, threadId, [skill(1), skill(2), skill(3)]);
    const links = await t.query(internal.inference.webLinks.forReply, { assistantId: replyId, userId: "ann" });

    expect(links.length).toBeLessThanOrEqual(8_192);
    const open = linkMatcher(links);
    expect(open(PERSON)).toBe(PERSON);
    for (const page of brandResourceUrls()) expect(open(page), page).toBe(new URL(page).href);
  });

  test("nobody else's reply lists any links", async () => {
    const t = setup();
    const { replyId } = await chat(t, [{ role: "user", content: `Read ${PERSON}` }]);
    await seat(t, "gus");
    expect(await t.query(internal.inference.webLinks.forReply, { assistantId: replyId, userId: "gus" })).toEqual([]);
    expect(await t.query(internal.inference.webLinks.forReply, { assistantId: replyId, userId: "ann" })).toContain(PERSON);
  });
});
