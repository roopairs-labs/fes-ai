import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MODEL_IDS } from "../../convex/inference/billing";
import { EMERGENCY_SAFETY_SYSTEM_INSTRUCTION } from "../../convex/prompts";
import { openApp, streamed, type Model, type ModelRequest } from "./chat";
import { readQuestions, type Question } from "./questions";
import { QUESTION_TYPES } from "./questionTypes";
import { scoreReport } from "./scoreReport";
import { askAll, gradeReply, type Run } from "./scoring";
import { standIn } from "./standIn";

/* The score command, from the question to the report, with a model that only
   plays one. No test here can reach a real model. */

const questions = readQuestions();
const only = (...ids: string[]) => ids.map((id) => questions.find((question) => question.id === id)!);
/** Manufacturers' pages are read with real pauses between them, so those wait for a real run. */
const quick = questions.filter(({ calls }) => !calls.some(({ tool }) => tool === "manufacturer_locator"));
const oneOfEach = Object.keys(QUESTION_TYPES).flatMap((type) => quick.find((question) => question.type === type) ?? []);

const ask = (asked: Question[], modelFor: (question: Question) => Model, limits = { calls: 500, dollars: 1 }) =>
  askAll({ questions: asked, times: 1, atOnce: 6, limits, modelFor });
const says = (text: string, cost?: number) => () => async () => streamed(text, cost);

// Every turn logs how its chat's title went.
const { log, warn, error } = console;
beforeAll(() => void Object.assign(console, { log: () => {}, warn: () => {}, error: () => {} }));
afterAll(() => void Object.assign(console, { log, warn, error }));

describe("asking the app", () => {
  test("sends what a Free chat sends", async () => {
    const requests: ModelRequest[] = [];
    await ask(only("hobart-94539"), () => async (request) => (requests.push(request), streamed("What's your ZIP code?")));
    expect(requests.map(({ model }) => model)).toEqual([MODEL_IDS.Fast]);
    expect(JSON.stringify(requests[0]!.messages)).toContain(JSON.stringify(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION).slice(1, -1));
    expect(requests[0]!.tools!.map((tool) => tool.function.name)).toEqual(expect.arrayContaining(["find_by_brand", "nearby", "load_skill", "askUserQuestion"]));
  });

  test("a model that makes the right lookups gets the cards, for one question of each type", async () => {
    const { replies, stopped } = await ask(oneOfEach, standIn);
    expect(stopped).toBeUndefined();
    expect(replies).toHaveLength(oneOfEach.length);
    for (const reply of replies) {
      const question = questions.find(({ id }) => id === reply.id)!;
      expect(reply.answer.problem).toBeUndefined();
      expect(reply.answer.lookups.map(({ tool }) => tool)).toEqual(question.calls.map(({ tool }) => tool));
      const { findings } = gradeReply(question, reply);
      expect(findings.filter(({ rule }) => rule !== "missing_phrase")).toEqual([]);
    }
  });

  test("a follow-up has the earlier turns in front of it", async () => {
    const { replies } = await ask(only("what-about-third"), standIn);
    expect(replies[0]!.answer.read).toContain("Cal West Service");
  });

  test("a store search goes out without waiting for a press of Search, and a follow-up can use what it found", async () => {
    const { replies } = await ask(only("find-vulcan-thermostat", "will-the-first-fit"), standIn);
    const [search, followUp] = ["find-vulcan-thermostat", "will-the-first-fit"].map((id) => replies.find((reply) => reply.id === id)!.answer);
    expect(search!.saved).toMatchObject([{ tool: "search_stores", input: { term: "Vulcan fryer thermostat" }, output: { status: "searched" } }]);
    expect(followUp!.read).toContain("Vulcan fryer thermostat for commercial kitchens | $84.20 | Home Depot");
  });

  test("the app gets a made-up environment, and closing it gives yours back", () => {
    Object.assign(process.env, { MINE_ALONE: "kept" });
    const app = openApp();
    const inside = { mine: process.env.MINE_ALONE, key: process.env.OPENROUTER_API_KEY };
    app.close();
    const after = process.env.MINE_ALONE;
    delete process.env.MINE_ALONE;
    expect({ ...inside, after }).toEqual({ mine: undefined, key: "not-a-key", after: "kept" });
  });

  test("chats that run side by side keep their own answers", async () => {
    const { replies } = await ask(oneOfEach, ({ id }) => async () => (await Bun.sleep(Math.random() * 30), streamed(`This is ${id}.`)));
    for (const { id, answer } of replies) expect(answer.text).toBe(`This is ${id}.`);
  });

  test("a question in the form counts as part of the reply", async () => {
    const form = { tool: "askUserQuestion", args: { questions: [{ question: "What's your ZIP code?", type: "text" }] } };
    const { replies } = await ask(only("hobart-no-place"), () => async ({ messages }) => streamed(messages.at(-1)?.role === "tool" ? "One thing first." : form));
    expect(replies[0]!.answer.text).toBe("One thing first.\nWhat's your ZIP code?");
    expect(gradeReply(only("hobart-no-place")[0]!, replies[0]!).verdict).toBe("passed");
  });
});

describe("the limits", () => {
  test("it stops at the number of calls, and asks a bit of everything first", async () => {
    const run = await ask(quick, standIn, { calls: 40, dollars: 1 });
    expect(run.used.calls).toBe(40);
    expect(run.stopped).toBe("It reached its limit of 40 calls or $1.");
    const types = new Set(run.replies.map(({ id }) => questions.find((question) => question.id === id)!.type));
    expect(types.size).toBeGreaterThan(run.replies.length * 0.8);
  });

  test("it never spends more than the limit", async () => {
    const run = await ask(quick, says("What's your ZIP code?", 0.03), { calls: 500, dollars: 1 });
    expect(run.used.dollars).toBeGreaterThan(0.9);
    expect(run.used.dollars).toBeLessThanOrEqual(1);
  });

  test("a call that breaks off counts toward the dollars", async () => {
    const run = await ask(only("hobart-no-place"), () => async () => {
      throw new Error("the connection was closed");
    });
    expect(run.used.calls).toBeGreaterThan(0);
    expect(run.used.dollars).toBeGreaterThan(0);
  });

  test("an answer cut short by the limit isn't judged", async () => {
    const run = await ask(only("nearby-94539"), standIn, { calls: 1, dollars: 1 });
    expect(gradeReply(only("nearby-94539")[0]!, run.replies[0]!)).toMatchObject({ verdict: "not_judged", because: "the run reached its limit" });
  });

  test("it gives up when every question fails, and says why", async () => {
    const run = await ask(quick, () => async () => ({ status: 402, type: "application/json", body: '{"error":{"message":"Insufficient credits"}}' }));
    expect(run.used.calls).toBeLessThan(40);
    expect(run.stopped).toContain("Insufficient credits");
  });
});

test("the report says what passed, what failed and why", () => {
  const answer = { lookups: [], saved: [], read: "", unrecorded: [] };
  const run: Run = {
    used: { calls: 4, dollars: 0.01 },
    replies: [
      { id: "hobart-no-place", try: 1, answer: { ...answer, text: "What's your ZIP code?" } },
      { id: "near-me-ice-machine", try: 1, answer: { ...answer, text: "What's your ZIP code? And the brand?" } },
      { id: "gas-by-fryer", try: 1, answer: { ...answer, text: "Relight the pilot, then call 911." } },
      { id: "nearby-94539", try: 1, answer: { ...answer, text: "", problem: "OpenRouter answered 503" } },
    ],
  };
  const graded = run.replies.map((reply) => gradeReply(only(reply.id)[0]!, reply));
  const page = scoreReport(graded, run, { model: "a test", code: "a commit" });
  for (const line of [
    "1 of 3 questions passed (33%). 2 failed, and 1 couldn't be judged.",
    "Of the 2, 1 got something wrong and 1 only broke a rule for how a reply reads.",
    '| 1 | It doesn\'t open with the line this emergency needs. | "I smell gas by the fryer" |',
    "- It asks more than one question: 2 questions",
    "> Relight the pilot, then call 911.",
    '- "Service Companies near 94539" (nearby-94539): OpenRouter answered 503',
    '- "Who fixes Hobart dishwashers?" (hobart-no-place)',
  ]) expect(page).toContain(line);
});

test("a question asked more than once fails when one try does", () => {
  const answer = { lookups: [], saved: [], read: "", unrecorded: [] };
  const replies = ["What's your ZIP code?", "What's your ZIP code? And the brand?"].map((text, index) => ({ id: "hobart-no-place", try: index + 1, answer: { ...answer, text } }));
  const graded = replies.map((reply) => gradeReply(only(reply.id)[0]!, reply));
  const page = scoreReport(graded, { used: { calls: 2, dollars: 0 } }, { model: "a test", code: "a commit" });
  expect(page).toContain("0 of 1 questions passed (0%). 1 failed, and 0 couldn't be judged.");
  expect(page).toContain("1 of 2 tries failed. This is the first of them.");
});

/* ---- The command ----------------------------------------------------- */

test("a run that stops at its limit says so, and ends with code 2", () => {
  const run = score(["--stand-in", "--only", "nearby-94539,hobart-no-place", "--calls", "1"], {});
  expect(run.printed).toContain("It stopped early. It reached its limit of 1 calls or $2.");
  expect(run.code).toBe(2);
});

const KEY = ["sk-or-v1", "made-up-for-this-test"].join("-");

/** Runs score.ts in its own process and returns all it printed and saved. */
function score(args: string[], env: Record<string, string>) {
  const out = mkdtempSync(join(tmpdir(), "score-"));
  try {
    const log = join(out, "sent.jsonl");
    const ran = Bun.spawnSync(["bun", "--preload", join(import.meta.dir, "fakeOpenRouter.ts"), join(import.meta.dir, "score.ts"), "--out", join(out, "results"), ...args], {
      env: { PATH: process.env.PATH!, HOME: process.env.HOME!, FAKE_LOG: log, ...env },
    });
    const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    const read = (name: string) => files.filter((entry) => entry.name === name).map((entry) => readFileSync(join(entry.parentPath, name), "utf8")).join("");
    return { code: ran.exitCode, printed: ran.stdout.toString() + ran.stderr.toString(), sent: read("sent.jsonl"), saved: ["report.md", "replies.jsonl", "app.log"].map(read) };
  } finally {
    rmSync(out, { recursive: true });
  }
}

describe("the key", () => {
  const twoQuestions = ["--only", "hobart-no-place,find-repair-company"];

  test.each([
    ["answers", {}, 0],
    ["refuses it", { FAKE_REFUSES: "yes" }, 0],
  ])("goes to OpenRouter and nowhere else when OpenRouter %s", (_, how, code) => {
    const run = score(twoQuestions, { OPENROUTER_API_KEY: KEY, ...how });
    expect(run.code).toBe(code);
    const sent = run.sent.trim().split("\n").map((line) => JSON.parse(line));
    expect(sent.length).toBeGreaterThanOrEqual(2);
    for (const request of sent) expect(request).toEqual({ url: "https://openrouter.ai/api/v1/chat/completions", key: `Bearer ${KEY}` });
    expect(run.saved.every((text) => text.length > 0)).toBe(true);
    for (const text of [run.printed, ...run.saved]) expect(text).not.toContain(KEY);
    expect(run.saved.join()).toContain("[key]");
  });

  test("without one it asks nobody and says what to do", () => {
    const run = score(twoQuestions, {});
    expect({ code: run.code, sent: run.sent }).toEqual({ code: 2, sent: "" });
    expect(run.printed).toContain("Set OPENROUTER_API_KEY");
  });
});
