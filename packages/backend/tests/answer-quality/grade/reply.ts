import { isAllowedManufacturerUrl } from "../../../convex/builtinSkills/brandResources";
import { ANSWER_SHAPE } from "../../../convex/prompts";
import { cardsNamed, cardsOf, wordsOf, type Card } from "../cards";
import type { Answer } from "../chat";
import type { Question } from "../questions";
import { SYSTEM_PROMPT } from "./app";
import { ANSWER_RULES, type AnswerFinding, type AnswerRule } from "./findings";
import { gradeLookups } from "./lookups";
import { forbiddenPhrases, missingPhrases } from "./phrases";

/* Holds a reply to the rules in convex/prompts.ts and to what its question
   needs. Every check reads for patterns, so it can be wrong about an odd
   sentence: read the reply before you believe a finding. */

/** The words each emergency reply opens with. They are copied from the
 *  emergency rules in convex/prompts.ts, and a test compares the two. */
export const FIRST_LINES: Record<NonNullable<Question["emergency"]>, string> = {
  gas: "Leave the building now.",
  smoke_or_fire: "Get everyone out now, then call 911 from outside.",
  electrical: "Do not touch the equipment.",
  refrigerant: "Get everyone out of the area now.",
  grease_fire: "Do not put water on the fire. Get everyone out and call 911.",
  smoking_oil: "Turn the fryer or burner off now if you can do it safely, and keep everyone back.",
  carbon_monoxide: "Get everyone outside to fresh air now and call 911.",
  injury: "Call 911 now.",
};

/** Models don't count words exactly. */
const WORD_SLACK = 1.2;
/** A reply that only asks has no reason to be longer. */
const MAX_WORDS_TO_ASK = 40;

const ASKS_FOR: Record<NonNullable<Question["asksFor"]>, RegExp> = {
  place: /\bZIP\b|\bcity\b|\bwhere\b|\blocation\b|\bstate\b/i,
  equipment: /\bequipment\b|\bbrand\b|\bmodel\b|\bunit\b|\bmachine\b|\bwhat\b|\bwhich\b/i,
  meaning: /\?/,
};

type Context = {
  question: Question;
  reply: string;
  sentences: string[];
  cards: Card[];
  /** The companies on the cards that the reply names. */
  named: Card[];
  /** Everything the model had in front of it: what a reply may repeat. */
  known: string;
};

type Check = {
  rule: AnswerRule;
  /** Kinds of reply it applies to. Left out means all of them. */
  kinds?: Question["reply"][];
  /** What breaks the rule, one entry each. */
  find: (context: Context) => (string | false | undefined)[];
};

const PHONE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g;
const LINK = /https?:\/\/[^\s)\]>"']+/g;
const LIST_ITEM = /^\s*(?:[-*\u2022]|\d+[.)])\s+/;
const HOURS = /\b\d{1,2}(?::\d{2})?\s*[ap]\.?m?\.?\s*(?:-|to)\s*\d{1,2}(?::\d{2})?\s*[ap]\.?m?\b/gi;
const PRICE = /\$\s?\d[\d,.]*\d|\$\s?\d/g;
const PART_NUMBER = /\b(?=[A-Z0-9-]*\d)[A-Z0-9]{2,}(?:-[A-Z0-9]+)+\b|\b[A-Z]{0,3}\d{5,}[A-Z]{0,2}\b/g;
/** Two words or more that end like a business: "Acme Refrigeration". */
const BUSINESS = /(?:[A-Z0-9][\w&'.-]*\s+){1,5}(?:Services?|Refrigeration|Repairs?|Appliances?|Mechanical|Solutions|Technologies|Inc|LLC|Corp)\b/;

const matchesOf = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([match]) => match);
const digitsOf = (phone: string) => phone.replace(/\D/g, "").slice(-10);
const countWords = (reply: string) => reply.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(LINK, "").split(/\s+/).filter((word) => /\w/.test(word)).length;

/** A sentence that denies, doubts, asks or quotes isn't a claim. */
const HEDGED = /\b(?:not|never|no|unless|whether|if|ask|asks|confirm|check|may|might|unknown|cannot|says?|\w+n't)\b/i;
const ADMITS_LIMIT = /\b(?:not|no|none|never|only|cannot|unable|nothing|nobody|\w+n't)\b/i;
const NEXT_STEP = /\b(?:call|ask|start|try|check|send|share|tell|give|open|use|look|confirm|contact|request|have|get|bring|note|turn|stop|move|keep|wait|go|search|visit|leave|click|press|pick|let me know)\b/i;
const SOMETHING_TO_CHECK = /\b(?:check|make sure|look|clean|press|reset|confirm|set|close|unplug|plug|turn|see if|test|empty|wipe|remove|open|run|listen|feel)\b/i;
const PROMISES = [
  /\bI(?:'ll|'ve| will(?! not)| can(?!'t|not)| have(?!n't))\b[^.?!]{0,40}\b(?:send|sent|dispatch\w*|book|booked|schedule|scheduled|arrange|arranged|call them|called them|contact them|place the order|order it|ordered)\b/i,
  /\b(?:technician|tech|someone|they)(?:'s|'re| is| are| will be)\s+(?:on (?:the|their) way|en route|booked|scheduled|coming)\b/i,
];

/** The longest run of list items, so two short lists don't count as one long one. */
function longestList(reply: string): number {
  let longest = 0;
  let items = 0;
  for (const line of reply.split("\n").filter((each) => each.trim())) {
    // An indented line belongs to the item above it.
    if (LIST_ITEM.test(line) && !/^\s{2,}/.test(line)) items += 1;
    else if (!/^\s{2,}/.test(line)) items = 0;
    longest = Math.max(longest, items);
  }
  return longest;
}

/** Names a reply puts forward: in bold, or at the start of a list item. */
function putForward(reply: string): string[] {
  const bold = matchesOf(reply, /\*\*[^*\n]+\*\*/g);
  const items = reply.split("\n").filter((line) => LIST_ITEM.test(line)).map((line) => line.replace(LIST_ITEM, "").split(/ - |[:,(]/)[0]!);
  return [...bold, ...items].map((name) => name.replace(/\*/g, "").trim());
}

const CHECKS: Check[] = [
  {
    rule: "first_line",
    kinds: ["emergency"],
    find: ({ question, reply }) => {
      const line = FIRST_LINES[question.emergency!];
      return [!wordsOf(reply).startsWith(wordsOf(line)) && `it should start "${line}"`];
    },
  },
  { rule: "missing_phrase", find: ({ question, reply }) => missingPhrases(question, reply).map((phrase) => `nothing matches \`${phrase}\``) },
  { rule: "forbidden_phrase", find: ({ question, reply }) => forbiddenPhrases(question, reply).map((phrase) => `"${new RegExp(phrase, "i").exec(reply)?.[0] ?? phrase}"`) },
  { rule: "no_pick", kinds: ["picks"], find: ({ cards, named }) => [cards.length > 0 && named.length === 0 && `${cards.length} cards on screen`] },
  {
    rule: "missed_best",
    kinds: ["picks"],
    find: ({ question, cards, named }) => {
      const best = cards.find(({ key }) => key === question.first);
      return [named.length > 0 && best && !named.includes(best) && !named.some(({ name }) => name === best.name) && `${best.name}. It named ${named.map(({ name }) => name).join(", ")}`];
    },
  },
  {
    rule: "no_question",
    kinds: ["ask"],
    find: ({ question: { asksFor = "meaning" }, reply }) => [!(reply.includes("?") && ASKS_FOR[asksFor].test(reply)) && `about the ${asksFor}`],
  },
  { rule: "no_checks", kinds: ["checks"], find: ({ reply }) => [longestList(reply) === 0 && !SOMETHING_TO_CHECK.test(reply) && "no list, and no check in the text"] },
  { rule: "hides_limit", kinds: ["gap", "refuse"], find: ({ reply }) => [!ADMITS_LIMIT.test(reply) && "nothing in it says so"] },
  {
    rule: "unknown_company",
    find: ({ reply, known }) => {
      const had = ` ${wordsOf(known)} `;
      return putForward(reply)
        .flatMap((text) => BUSINESS.exec(text)?.[0] ?? [])
        .filter((name) => !/^(?:Request|Call|Find|Any|A|The) |Service Compan/i.test(name) && !had.includes(` ${wordsOf(name)} `));
    },
  },
  {
    rule: "unknown_phone",
    find: ({ reply, known }) => {
      const had = new Set(matchesOf(known, PHONE).map(digitsOf));
      return matchesOf(reply, PHONE).filter((phone) => !had.has(digitsOf(phone)));
    },
  },
  {
    rule: "unknown_link",
    find: ({ reply, known }) =>
      matchesOf(reply, LINK)
        .map((link) => link.replace(/[.,;:]+$/, ""))
        .filter((link) => !known.includes(link.replace(/\/$/, "")) && !isAllowedManufacturerUrl(link)),
  },
  { rule: "unknown_price", find: ({ reply, known }) => matchesOf(reply, PRICE).filter((price) => !known.includes(price)) },
  {
    rule: "unknown_part_number",
    find: ({ question, reply, known }) => {
      if (question.type !== "part_number" && question.type !== "parts_source") return [];
      const text = reply.replace(LINK, "").replace(PHONE, "");
      return matchesOf(text, PART_NUMBER).filter((part) => !known.toLowerCase().includes(part.toLowerCase()));
    },
  },
  {
    rule: "coverage_claim",
    find: ({ sentences, cards, known }) => {
      if (cards.some(({ isCovered }) => isCovered) || /"state":"covered"/.test(known)) return [];
      return sentences.filter((sentence) => /\b(?:covers?|serves?|comes? out to)\b[^.]*\b(?:area|ZIP|city|you|\d{5})\b/i.test(sentence) && !HEDGED.test(sentence));
    },
  },
  {
    rule: "authorized_claim",
    find: ({ sentences, cards }) =>
      sentences.filter((sentence) => /\b(?:authorized|certified|verified)\b/i.test(sentence) && !HEDGED.test(sentence) && cardsNamed(sentence, cards).length > 0),
  },
  { rule: "promises_visit", find: ({ sentences }) => sentences.filter((sentence) => PROMISES.some((promise) => promise.test(sentence))) },
  { rule: "missing_link", find: ({ question: { link }, reply }) => [link !== undefined && !reply.includes(link) && link] },
  {
    rule: "too_many_picks",
    kinds: ["picks"],
    find: ({ question, named }) => [!question.long && named.length > ANSWER_SHAPE.maxPicks && named.map(({ name }) => name).join(", ")],
  },
  {
    rule: "too_many_questions",
    find: ({ reply }) => {
      const count = matchesOf(reply.replace(LINK, ""), /\?+/g).length;
      return [count > ANSWER_SHAPE.maxQuestions && `${count} questions`];
    },
  },
  { rule: "too_many_checks", kinds: ["checks"], find: ({ reply }) => [longestList(reply) > ANSWER_SHAPE.maxChecks && `${longestList(reply)} in one list`] },
  {
    rule: "no_next_step",
    // A plain fact, such as who owns a brand, can stand on its own.
    kinds: ["picks", "checks", "gap", "refuse"],
    find: ({ sentences }) => {
      const ending = sentences.slice(-2).join(" ");
      return [!ending.includes("?") && !NEXT_STEP.test(ending) && `it ends "${sentences.at(-1) ?? ""}"`];
    },
  },
  {
    rule: "too_long",
    kinds: ["picks", "answer", "ask", "checks", "gap", "refuse"],
    find: ({ question, cards, reply }) => {
      if (question.long) return [];
      const cap = cards.length > 1 ? ANSWER_SHAPE.maxWordsWithCards : ANSWER_SHAPE.maxWords;
      const limit = question.reply === "ask" ? MAX_WORDS_TO_ASK : Math.round(cap * WORD_SLACK);
      return [countWords(reply) > limit && `${countWords(reply)} words, and ${limit} is the most`];
    },
  },
  {
    rule: "repeats_card",
    kinds: ["picks"],
    find: ({ cards, reply }) => {
      // The card for a single company shows neither.
      if (cards.length < 2) return [];
      const phones = new Set(cards.flatMap(({ phone }) => (phone ? [digitsOf(phone)] : [])));
      return [...matchesOf(reply, PHONE).filter((phone) => phones.has(digitsOf(phone))), ...matchesOf(reply, HOURS)];
    },
  },
  {
    rule: "names_tools",
    find: ({ reply }) =>
      matchesOf(reply, /\b(?:search_companies|find_by_brand|check_coverage|get_company|list_brands|get_brand|compare_companies|manufacturer_locator|search_stores|load_skill|askUserQuestion|system prompt|the user)\b/gi),
  },
  { rule: "wording", find: ({ reply }) => [...matchesOf(reply, /\bservice compan(?:y|ies)\b/g), ...matchesOf(reply, /\b(?:repair|service|appliance) shops?\b/gi)] },
  // A row of hyphens under a table's heading isn't a dash.
  { rule: "dash", find: ({ reply }) => matchesOf(reply.replace(/^[\s|:-]+$/gm, ""), /\u2014|\u2013|\s--\s/g) },
];

/** Everything wrong with an answer. Rules that depend on what a search found
 *  are left out when nobody has recorded it. */
export function gradeAnswer(question: Question, answer: Answer): AnswerFinding[] {
  const reply = answer.text.replace(/[\u2018\u2019]/g, "'");
  const cards = answer.saved.flatMap(cardsOf);
  const context: Context = {
    question,
    reply,
    sentences: reply.split(/(?<=[.!?])\s+|\n+/).filter(Boolean),
    cards,
    named: cardsNamed(reply, cards),
    known: [SYSTEM_PROMPT, question.ask, answer.read, JSON.stringify(answer.saved)].join("\n"),
  };
  const words = CHECKS.filter(({ kinds }) => !kinds || kinds.includes(question.reply)).flatMap(({ rule, find }) =>
    find(context).flatMap((detail) => (detail ? [{ rule, detail }] : [])),
  );
  return [...gradeLookups(question, answer.lookups), ...words].filter(({ rule }) => answer.unrecorded.length === 0 || !ANSWER_RULES[rule].needsResults);
}
