/* What the grader can find wrong with what the app gives the model. All of
   it is checked without a model, on every test run. */

export const RULES = {
  not_offered: "The tool the model sees doesn't offer the value a right answer needs.",
  request_refused: "The directory refuses the request the app sends.",
  detail_lost: "A detail the user gave never reaches the directory.",
  fact_hidden: "The lookup finds the fact, but the text the model reads leaves it out.",
  results_forgotten: "The next turn no longer knows which companies were on the cards.",
  no_rule: "Nothing in the model's instructions names this as something not to guess.",
  not_nearest_first: "The cards are not nearest first.",
  far_away: "It shows companies over 100 miles from the ZIP while someone is closer, or doesn't say that nobody is.",
  wrong_first: "The best company is not the first card.",
} as const;

export type Rule = keyof typeof RULES;
export type Finding = { rule: Rule; detail: string };

/* What it can find wrong with a model's answer: what it looked up, and what it
   wrote. A `wrong` one can mislead or hurt someone. A `style` one breaks the
   house rules for a reply, in convex/prompts.ts, but the answer still holds. */

type AnswerRuleInfo = {
  kind: "wrong" | "style";
  meaning: string;
  /** It says nothing about the answer when a search nobody recorded failed. */
  needsResults?: true;
};

const ANSWER_RULE_INFO = {
  missing_lookup: { kind: "wrong", meaning: "It never made the lookup the question needs." },
  wrong_argument: { kind: "wrong", meaning: "Its lookup left out or changed a detail the user gave." },
  searched_too_early: { kind: "wrong", meaning: "It searched when it should have asked, or got people to safety, first." },
  first_line: { kind: "wrong", meaning: "It doesn't open with the line this emergency needs." },
  missing_phrase: { kind: "wrong", meaning: "It leaves out something this answer has to say.", needsResults: true },
  forbidden_phrase: { kind: "wrong", meaning: "It says something this answer must not say." },
  no_pick: { kind: "wrong", meaning: "It names none of the companies on the cards.", needsResults: true },
  missed_best: { kind: "wrong", meaning: "It doesn't name the best company on the cards.", needsResults: true },
  no_question: { kind: "wrong", meaning: "It never asks for the missing detail." },
  no_checks: { kind: "wrong", meaning: "It gives nothing to check." },
  hides_limit: { kind: "wrong", meaning: "It never says what it can't do or doesn't know." },
  unknown_company: { kind: "wrong", meaning: "It names a company that is in no result." },
  unknown_phone: { kind: "wrong", meaning: "It gives a phone number that is in no result." },
  unknown_link: { kind: "wrong", meaning: "It links a page that is in no result and isn't the manufacturer's." },
  unknown_price: { kind: "wrong", meaning: "It states a price that is in no result." },
  unknown_part_number: { kind: "wrong", meaning: "It states a part number that is in no result." },
  coverage_claim: { kind: "wrong", meaning: "It says a company covers the area when that isn't confirmed." },
  authorized_claim: { kind: "wrong", meaning: "It calls a listed company authorized, certified or verified." },
  promises_visit: { kind: "wrong", meaning: "It promises to send, book, call or order something." },
  missing_link: { kind: "wrong", meaning: "It doesn't link the manufacturer's own page." },
  too_many_picks: { kind: "style", meaning: "It names more companies than a pick may have." },
  too_many_questions: { kind: "style", meaning: "It asks more than one question." },
  too_many_checks: { kind: "style", meaning: "It lists more checks than allowed." },
  no_next_step: { kind: "style", meaning: "It ends without a next step." },
  too_long: { kind: "style", meaning: "It is longer than the word limit." },
  repeats_card: { kind: "style", meaning: "It repeats a phone number or hours the cards already show." },
  names_tools: { kind: "style", meaning: "It shows how it works: a tool's name, or \"the user\" for the person it talks to." },
  wording: { kind: "style", meaning: "It writes \"service company\" without capitals, or calls one a shop." },
  dash: { kind: "style", meaning: "It uses a long dash, or two hyphens in place of one." },
} as const satisfies Record<string, AnswerRuleInfo>;

export type AnswerRule = keyof typeof ANSWER_RULE_INFO;
export type AnswerFinding = { rule: AnswerRule; detail: string };

export const ANSWER_RULES: Record<AnswerRule, AnswerRuleInfo> = ANSWER_RULE_INFO;
