import { describe, expect, test } from "bun:test";

import { gradeApp, gradeLookup } from "./grade/app";
import type { Rule } from "./grade/findings";
import { gradeResults } from "./grade/results";
import { historyText, playCalls, type PlayedCall } from "./play";
import { dataGap, dataState, readQuestions, type Question } from "./questions";
import { QUESTION_TYPES } from "./questionTypes";
import { recordedDirectory } from "./recordings";
import { compareWithKnown, findWeakSpots } from "./weakSpots";

/* How to read and run this: docs/fes/cloud/answer-quality.md. */

const questions = readQuestions();

const question = (fields: Partial<Question>): Question => ({ ...questions[0]!, calls: [], facts: [], recalls: [], before: [], first: undefined, ...fields });

describe("the question set", () => {
  test("has 200 or more questions, each asked once", () => {
    expect(questions.length).toBeGreaterThanOrEqual(200);
    expect(new Set(questions.map(({ id }) => id)).size).toBe(questions.length);
    const asked = questions.map(({ ask, before }) => JSON.stringify([ask.toLowerCase(), before]));
    expect(new Set(asked).size).toBe(questions.length);
  });

  test("has 3 or more questions of every type", () => {
    const thin = Object.keys(QUESTION_TYPES).filter((type) => questions.filter((q) => q.type === type).length < 3);
    expect(thin).toEqual([]);
  });

  test("says what is missing wherever the data falls short", () => {
    const unexplained = questions.filter((q) => ["partly", "not_yet"].includes(dataState(q)) && !dataGap(q));
    expect(unexplained.map(({ id }) => id)).toEqual([]);
  });

  test("only expects facts and companies that the recorded answers hold", async () => {
    const wrong: string[] = [];
    for (const { id, calls, before, facts, recalls } of questions) {
      const held = (await playCalls(calls)).map(({ saved, text }) => JSON.stringify(saved) + text).join("\n").toLowerCase();
      const { results } = await historyText(before);
      wrong.push(...facts.filter((fact) => !held.includes(fact.toLowerCase())).map((fact) => `${id}: ${fact}`));
      wrong.push(...recalls.filter((name) => !results.includes(name)).map((name) => `${id}: ${name}`));
    }
    expect(wrong).toEqual([]);
  });
});

describe("what the app gives the model", () => {
  test("has no weak spot that isn't in known-weak.json, and sends no request", async () => {
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    globalThis.fetch = (async (url: unknown) => {
      sent.push(String(url));
      throw new Error("The question set must stay offline.");
    }) as unknown as typeof fetch;
    try {
      const { added, fixed } = compareWithKnown(await findWeakSpots(questions));
      if (added.length === 0 && fixed.length > 0) {
        console.log(
          `${fixed.length} known weak spots are fixed:\n  ${fixed.join("\n  ")}\n` +
            "Drop them from the list: bun tests/answer-quality/report.ts --save",
        );
      }
      expect(added).toEqual([]);
      expect(sent).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("the grader", () => {
  const rulesOf = (findings: { rule: Rule }[]) => findings.map(({ rule }) => rule);

  const lookup = (fields: Partial<PlayedCall>): PlayedCall => ({
    tool: "search_companies",
    input: {},
    saved: null,
    text: "",
    schema: { type: "object", properties: { type: { type: "string", description: "service-companies, manufacturers" }, zip: { type: "string" } } },
    requests: [],
    ...fields,
  });

  test("catches a value the tool never mentions", () => {
    expect(rulesOf(gradeLookup(lookup({ input: { type: "consultants" } })))).toEqual(["not_offered"]);
    expect(gradeLookup(lookup({ input: { type: "manufacturers" } }))).toEqual([]);
  });

  test("catches a request the directory refuses", async () => {
    const { client, requests } = recordedDirectory();
    await expect(client.call("search_companies", { type: "repair-shops", near: { zip: "94539" } })).rejects.toThrow();
    expect(rulesOf(gradeLookup(lookup({ requests })))).toEqual(["request_refused"]);
  });

  test("catches a ZIP that never reaches the directory", () => {
    const requests = [{ tool: "search_companies", args: { type: "manufacturers" }, refused: null, answered: true }];
    expect(rulesOf(gradeLookup(lookup({ input: { type: "manufacturers", zip: "94539" }, requests })))).toEqual(["detail_lost"]);
  });

  test("takes a city as sent when a brand search carries its state", () => {
    const input = { brand: "Rational", place: "Houston, TX" };
    const sending = (args: Record<string, unknown>) => {
      const requests = [{ tool: "find_by_brand", args: { brand: "Rational", ...args }, refused: null, answered: true }];
      return rulesOf(gradeLookup(lookup({ tool: "find_by_brand", input, requests })));
    };
    expect(sending({ state: "TX" })).toEqual([]);
    expect(sending({ state: "CA" })).toEqual(["detail_lost"]);
    expect(sending({})).toEqual(["detail_lost"]);
  });

  test("catches a fact the model never reads", async () => {
    const calls = [{ tool: "nearby" as const, args: { zip: "94539" } }];
    expect(await gradeApp(question({ calls, facts: ["United Service Technologies"] }))).toEqual([]);
    expect(rulesOf(await gradeApp(question({ calls, facts: ["not in the text"] })))).toEqual(["fact_hidden"]);
  });

  test("says so when nobody has recorded the answer to a search", async () => {
    const calls = [{ tool: "nearby" as const, args: { zip: "94539", radiusMiles: 100 } }];
    const findings = await gradeApp(question({ calls, facts: ["3.4"], first: "united-service-technologies-inc" }));
    expect(rulesOf(findings)).toEqual(["fact_hidden", "wrong_first"]);
    for (const { detail } of findings) expect(detail).toContain("no saved answer in docs/fes/mcp-transcripts for nearby");
  });

  test("catches a company the next turn has forgotten, unless the reply named it", async () => {
    const before = [{ ask: "Service Companies near 94539", calls: [], reply: "Call Cal West Service first." }];
    expect(await gradeApp(question({ before, recalls: ["Cal West Service"] }))).toEqual([]);
    expect(rulesOf(await gradeApp(question({ before, recalls: ["cal-west-service-inc"] })))).toEqual(["results_forgotten"]);
  });

  test("catches a missing rule in the model's instructions", async () => {
    expect(await gradeApp(question({ rule: "never invent" }))).toEqual([]);
    expect(rulesOf(await gradeApp(question({ rule: "zorblax" })))).toEqual(["no_rule"]);
  });

  test("catches cards that are out of order, far away, or led by the wrong company", async () => {
    const [call] = await playCalls([{ tool: "nearby", args: { zip: "94539" } }]);
    const saved = call!.saved as Extract<PlayedCall["saved"], { tool: "nearby" }>;
    const withMiles = (miles: (at: number) => number): PlayedCall[] => [
      { ...call!, saved: { ...saved, output: { ...saved.output, results: saved.output.results.map((row, at) => ({ ...row, miles: miles(at) })) } } },
    ];
    const asked = question({ first: "united-service-technologies-inc" });
    expect(gradeResults(asked, [call!])).toEqual([]);
    expect(rulesOf(gradeResults(asked, withMiles((at) => 50 - at)))).toEqual(["not_nearest_first"]);
    expect(rulesOf(gradeResults(asked, withMiles((at) => 200 + at)))).toEqual(["far_away"]);
    expect(rulesOf(gradeResults(question({ first: "cal-west-service-inc" }), [call!]))).toEqual(["wrong_first"]);
  });

  test("lets far companies through only when nobody is closer and the model reads that", async () => {
    const [call] = await playCalls([{ tool: "find_by_brand", args: { brand: "Hobart", relation: "services", zip: "94539" } }]);
    const saved = call!.saved as Extract<PlayedCall["saved"], { tool: "find_by_brand" }>;
    const [row] = saved.output.results;
    const cards = (text: string, ...rows: Partial<typeof row>[]): PlayedCall[] => [
      { ...call!, text, saved: { ...saved, output: { ...saved.output, results: rows.map((change) => ({ ...row!, ...change })) } } },
    ];
    const rules = (played: PlayedCall[]) => rulesOf(gradeResults(question({}), played));
    const NOBODY = "None of these companies is known to be within 100 miles.";
    expect(rules(cards("", { miles: 12 }, { miles: 140 }))).toEqual(["far_away"]);
    expect(rules(cards(NOBODY, { miles: 140 }, { miles: 300 }))).toEqual([]);
    expect(rules(cards("", { miles: 140 }, { miles: 300 }))).toEqual(["far_away"]);
    expect(rules(cards("", { miles: 12 }, { miles: 140, coverage: { ...row!.coverage, state: "edge" } as never }))).toEqual([]);
  });
});
