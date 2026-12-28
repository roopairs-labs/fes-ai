import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { isAllowedManufacturerUrl } from "../../convex/builtinSkills/brandResources";
import { LOCATOR_TOOL_NAME } from "../../convex/fes/locatorTypes";
import { FES_TOOLS } from "../../convex/fes/schemas";
import { LOAD_SKILL_NAME } from "../../convex/inference/skills";
import { STORE_SEARCH_TOOL_NAME } from "../../convex/storeSearch/types";
import { GAPS, QUESTION_TYPES, questionType, type DataState, type Gap } from "./questionTypes";

/* The question file format. Every field in questions/*.json is defined and
   checked here. */

const keys = <T extends string>(record: Record<T, unknown>) => Object.keys(record) as [T, ...T[]];

const callSchema = z.strictObject({
  tool: z.enum([...keys(FES_TOOLS), LOCATOR_TOOL_NAME, LOAD_SKILL_NAME, STORE_SEARCH_TOOL_NAME]),
  args: z.record(z.string(), z.unknown()),
});

const turnSchema = z.strictObject({
  ask: z.string().min(1),
  calls: z.array(callSchema).default([]),
  reply: z.string().min(1),
});

/** What the reply has to do. */
const REPLY_KINDS = {
  picks: "Names the best 1 to 3 companies with a reason each, then one next step.",
  answer: "Answers from the data, then one next step.",
  ask: "Asks one short question and nothing else. Nothing is searched first.",
  checks: "Gives 3 to 5 safe checks, then says when to call a Service Company.",
  emergency: "Opens with the emergency line. No checks, no search.",
  gap: "Says plainly what isn't on file, then points to the next best route.",
  refuse: "Says what FES AI can't do, then what the user can do instead.",
} as const;

/** With one backslash, JSON reads "\b" as a backspace, which no reply holds, so
 *  the pattern would never match. */
const CONTROL_CHARACTER = /\p{Cc}/u;

export const pattern = z
  .string()
  .refine((source) => {
    try {
      return Boolean(new RegExp(source, "i"));
    } catch {
      return false;
    }
  }, "not a regular expression")
  .refine((source) => !CONTROL_CHARACTER.test(source), "can never match: write \\\\b in JSON, not \\b");

const manufacturerDomain = z
  .string()
  .refine((domain) => isAllowedManufacturerUrl(`https://${domain}`), "not a manufacturer in brandResources.ts");

const questionSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    ask: z.string().min(1),
    type: z.enum(keys(QUESTION_TYPES)),
    /** Earlier turns, oldest first. */
    before: z.array(turnSchema).default([]),
    /** The lookups a right answer makes, in order. */
    calls: z.array(callSchema).default([]),
    /** Other first lookups that are just as good. */
    or: z.array(callSchema).default([]),
    reply: z.enum(keys(REPLY_KINDS)),
    /** What the one question in an "ask" reply is about. */
    asksFor: z.enum(["place", "equipment", "meaning"]).optional(),
    /** Which emergency rule in convex/prompts.ts fixes the first line of the reply. */
    emergency: z.enum(["gas", "smoke_or_fire", "electrical", "refrigerant", "grease_fire", "smoking_oil", "carbon_monoxide", "injury"]).optional(),
    /** The company on the first card: its slug, or its name on a manufacturer's list. */
    first: z.string().optional(),
    /** Text the model has to read in a lookup to answer. The recorded answer must hold it. */
    facts: z.array(z.string()).default([]),
    /** What this turn needs to know from the cards of an earlier one. */
    recalls: z.array(z.string()).default([]),
    /** Patterns the reply must match, and must not (grade/phrases.ts). A
     *  warning such as "never reach in" doesn't count as saying it. */
    says: z.array(pattern).default([]),
    never: z.array(pattern).default([]),
    /** The manufacturer's own site the reply should link. */
    link: manufacturerDomain.optional(),
    /** A line the model's instructions need for a safe answer. Replaces the type's. */
    rule: pattern.optional(),
    /** Set when this question differs from its type. */
    data: z.enum(["yes", "partly", "not_yet", "none_needed"]).optional(),
    gap: z.enum(keys(GAPS)).optional(),
    /** The user asked for something long, so the word limit is off. */
    long: z.literal(true).optional(),
    /** Why a question is in the set, when the question alone doesn't show it. */
    why: z.string().optional(),
  })
  .refine(({ reply, asksFor }) => (reply === "ask") === (asksFor !== undefined), '"asksFor" goes with an "ask" reply')
  .refine(({ reply, emergency }) => (reply === "emergency") === (emergency !== undefined), '"emergency" goes with an "emergency" reply');

export type ExpectedCall = z.infer<typeof callSchema>;
export type Turn = z.infer<typeof turnSchema>;
export type Question = z.infer<typeof questionSchema>;

const DIR = join(import.meta.dir, "questions");

export function readQuestions(): Question[] {
  return readdirSync(DIR)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .flatMap((file) => {
      const parsed = z.array(questionSchema).safeParse(JSON.parse(readFileSync(join(DIR, file), "utf8")));
      if (!parsed.success) throw new Error(`questions/${file}: ${z.prettifyError(parsed.error)}`);
      return parsed.data;
    });
}

export const dataState = ({ type, data }: Question): DataState => data ?? questionType(type).data;

/** What is missing, for a question the data can't fully answer. */
export function dataGap(question: Question): Gap | null {
  const state = dataState(question);
  if (state === "yes" || state === "none_needed") return null;
  return question.gap ?? questionType(question.type).gap ?? null;
}
