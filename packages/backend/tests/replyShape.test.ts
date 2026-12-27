import { expect, test } from "bun:test";

import { withAgentPrompt } from "../convex/agentKit/policy";
import { STARTER_AGENTS } from "../convex/agentKit/starters";
import { BUILTIN_SKILLS, withBuiltinSkills } from "../convex/builtinSkills";
import { createAskUserQuestionTool } from "../convex/inference/askQuestion";
import {
  ANSWER_SHAPE,
  buildLockedSystemPrompt,
  buildSystemPrompt,
} from "../convex/prompts";

/* The product rule: short answers, one to three picks, why, next step. Every
   section read fine alone while the assembled prompt argued with itself (one
   question at most, then "up to 4"), so these tests read the whole prompt the
   way the model gets it, in every chat mode. */

const signedIn = {
  search: true,
  now: 0,
  userName: "Pat",
  timeZone: "America/Chicago",
  locale: "en-US",
  hasLocation: true,
  skills: withBuiltinSkills([]),
};

const SEARCHING_MODES: Record<string, string> = {
  "signed in": buildSystemPrompt(signedIn),
  "no web search on this deployment": buildSystemPrompt({ ...signedIn, search: false }),
  "paid with every tool": buildSystemPrompt({
    ...signedIn,
    htmlEnabled: true,
    imageToolEnabled: true,
    memoryContext: { staticFacts: [], dynamicFacts: [], memories: [] },
    mcpIntegrations: [{ name: "Gmail" }],
  }),
  incognito: buildSystemPrompt({
    search: false,
    now: 0,
    hasLocation: false,
    skills: withBuiltinSkills([]),
  }),
};

const MODES: Record<string, string> = {
  ...SEARCHING_MODES,
  locked: buildLockedSystemPrompt("Pat"),
  ...Object.fromEntries(
    STARTER_AGENTS.map((agent) => [
      `${agent.name} agent`,
      withAgentPrompt(buildSystemPrompt(signedIn), agent),
    ]),
  ),
};

const PLAYBOOKS = BUILTIN_SKILLS.filter((skill) =>
  skill.instructions.includes("Owner-safe checks"),
);

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const COUNT = `(?:\\d+|${COUNT_WORDS.join("|")})`;
const CAP = new RegExp(
  `\\b(?:${COUNT} to|up to|at most|more than) (${COUNT})\\b|\\b(${COUNT}) (?:\\w+ )?(?:questions?|checks|picks?|companies)\\b`,
  "gi",
);

/** The top of every range, cap or plain count: "three to five" gives 5, "up to 4" gives 4, "7 checks" gives 7. */
function caps(clause: string): number[] {
  return [...clause.matchAll(CAP)].map(([, limit, plain]) => {
    const count = (limit ?? plain)!;
    const word = COUNT_WORDS.indexOf(count.toLowerCase());
    return word >= 0 ? word : Number(count);
  });
}

/** Asks for several facts in one go: "gather the brand, the model, and the date",
 *  or "ask what it is, and for a photo". */
const FACT_LIST = /(?:^|[,;:-] )(?:gather|collect|ask for)\b[^,]*,[^,]*,|\bask\b[^?]*\band for\b/i;

/** Clauses that allow more than the reply shape does or forbid asking for a
 *  place, and sentences that ask for a list of facts at once. */
function contradictions(prompt: string): string[] {
  const limits: [RegExp, number][] = [
    [/\bquestions?\b/i, ANSWER_SHAPE.maxQuestions],
    [/\bchecks\b/i, ANSWER_SHAPE.maxChecks],
    [/\b(companies|picks?|options|list|best)\b/i, ANSWER_SHAPE.maxPicks],
  ];
  const clauses = prompt.split(/(?<=[.!?,;:])\s+|\n+/).filter((clause) => {
    if (/never ask.*\b(location|ZIP|city)\b/i.test(clause)) return true;
    const topic = limits.find(([noun]) => noun.test(clause));
    return topic !== undefined && caps(clause).some((cap) => cap > topic[1]);
  });
  const sentences = prompt.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => FACT_LIST.test(sentence));
  return [...clauses, ...sentences];
}

test("the contradiction check catches wordings like the ones that shipped", () => {
  for (const wording of [
    "Ask up to 4 crisp questions in one call.",
    "Never claim to know exactly where they are, and never ask the user for their location.",
    "Reply with a short list (three to five) with the most relevant first.",
    "Give at most seven checks, most likely first.",
    "Then give 7 checks.",
    "Ask 4 questions at most.",
    "Reply with the best 1 to 5, each with a short reason.",
    "Gather the brand, model number, serial number (from the data plate), install or purchase date, and who installed it.",
    "Ask for a photo or the text of the data plate, the model number, and the part number if they have it.",
    "Ask what the part is or does, and for a photo of the old part and any number printed on it.",
  ]) {
    expect({ wording, found: contradictions(wording).length }).toEqual({ wording, found: 1 });
  }
  expect(contradictions("Pick the best 1 to 3. Give 3 to 5 checks, and ask at most one question.")).toEqual([]);
});

test("the shape is one to three picks and one question", () => {
  expect(ANSWER_SHAPE.maxPicks).toBe(3);
  expect(ANSWER_SHAPE.maxQuestions).toBe(1);
  expect(ANSWER_SHAPE.maxWordsWithCards).toBeLessThan(ANSWER_SHAPE.maxWords);
});

for (const [mode, prompt] of Object.entries(MODES)) {
  test(`${mode}: picks, a reason, one next step, and a word limit`, () => {
    expect(prompt).toMatch(/pick the best 1 to 3[^.]*reason/i);
    expect(prompt).toMatch(/end with one next step/i);
    expect(prompt).toMatch(/3 to 5 checks/i);
    expect(prompt).toMatch(/under 150 words[^.]*under 80[^.]*cards/i);
  });

  test(`${mode}: nothing in the prompt contradicts the reply shape`, () => {
    expect(contradictions(prompt)).toEqual([]);
  });

  test(`${mode}: no em dash in anything it writes, and no stand-in for one`, () => {
    expect(prompt).toMatch(/never use em dashes[^.]*documents/i);
    expect(prompt).toMatch(/en dash or a double hyphen/i);
    expect(prompt).not.toMatch(/\u2013|\s--\s/);
  });
}

for (const [mode, prompt] of Object.entries(SEARCHING_MODES)) {
  test(`${mode}: a search with no place asks for the ZIP or city`, () => {
    expect(prompt).toMatch(/ask for the ZIP or city/i);
  });

  test(`${mode}: the pick rule covers locator cards and never shrinks the search`, () => {
    expect(prompt).toMatch(/manufacturer locator results show as cards/i);
    expect(prompt).toMatch(/pick from the top/i);
    expect(prompt).toMatch(/never lower a tool's limit to match/i);
  });

  test(`${mode}: a pick does the job they asked for, and is only called closest when it is`, () => {
    expect(prompt).toMatch(/pick from the top among the ones that do the job they asked for/i);
    expect(prompt).toMatch(/only call a company the closest or nearest when the results show miles/i);
  });

  test(`${mode}: one company's phone, hours and address can be given, because its card has none`, () => {
    expect(prompt).toMatch(/card for a single company shows no phone, hours or address[^.]*give it from the result/i);
    expect(prompt).toMatch(/if the result doesn't have it, tell them to click the card[^.]*full profile\. Never give one from memory/i);
  });
}

test("without web search on this deployment, nothing points to a switch or a page reader", () => {
  const prompt = SEARCHING_MODES["no web search on this deployment"];
  expect(prompt).toMatch(/can't search the web or open links/i);
  expect(prompt).not.toMatch(/fetchUrl|answerQuestion|enabling search/);
});

test("without it, a link into a connected app is opened there before anyone is asked to paste", () => {
  const prompt = buildSystemPrompt({ ...signedIn, search: false, mcpIntegrations: [{ name: "Notion" }] });
  expect(prompt).toMatch(/share a link, open it with a connected integration when one can, and otherwise ask them to paste/);
});

test("with it, someone who turned search off can turn it back on, and links still open", () => {
  const prompt = buildSystemPrompt({ ...signedIn, search: false, webEnabled: true });
  expect(prompt).toContain("suggest enabling search");
  expect(prompt).toContain("`fetchUrl`");
  expect(prompt).not.toMatch(/can't search the web/i);
});

test("a timezone is never used as the place for a company search", () => {
  expect(SEARCHING_MODES["signed in"]).toMatch(/timezone[\s\S]*never use it as the place for a company search/i);
});

test("the question form asks one question unless there is something to make", () => {
  const { description } = createAskUserQuestionTool({ said: [], onResult: async () => {} });
  expect(description).toMatch(/^Ask the user a question/);
  expect(contradictions(String(description))).toEqual([]);
});

test("no playbook contradicts the reply shape", () => {
  for (const { name, instructions } of BUILTIN_SKILLS) {
    expect({ name, conflicts: contradictions(instructions) }).toEqual({ name, conflicts: [] });
  }
});

test("troubleshooting playbooks ask for the checks that fit, not the whole list", () => {
  expect(PLAYBOOKS.length).toBeGreaterThan(0);
  for (const { name, instructions } of PLAYBOOKS) {
    expect({ name, fits: /give the 3 to 5 checks that fit/i.test(instructions) }).toEqual({ name, fits: true });
    expect({ name, conflicts: contradictions(instructions) }).toEqual({ name, conflicts: [] });
  }
});
