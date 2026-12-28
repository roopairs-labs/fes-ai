import type { Lookup } from "../chat";
import type { ExpectedCall, Question } from "../questions";
import type { AnswerFinding } from "./findings";

/* Whether the model made the lookups the question needs: the right tool, with
   every detail the user gave. */

/** Not searches: one opens a playbook, the other asks the person. */
const NOT_A_SEARCH = new Set(["load_skill", "askUserQuestion"]);
const FREE_TEXT = new Set(["brand", "equipmentBrand", "equipment", "query", "place", "skill", "term"]);

const words = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Products are searched by their words, so the order and a plural don't matter. */
const productWords = (value: unknown) => new Set(words(value).split(" ").map((word) => word.replace(/s$/, "")));

/** Free text counts as the same when one holds the other: "ice machine" and "commercial ice machine". */
function isSame(name: string, expected: unknown, actual: unknown): boolean {
  if (actual === undefined || actual === null) return false;
  if (name === "product") {
    const had = productWords(actual);
    return [...productWords(expected)].every((word) => had.has(word));
  }
  if (FREE_TEXT.has(name)) {
    const [a, b] = [words(expected), words(actual)];
    return b.length > 0 && (a.includes(b) || b.includes(a));
  }
  if (Array.isArray(expected) && Array.isArray(actual)) return Bun.deepEquals([...expected].sort(), [...actual].sort());
  return Bun.deepEquals(expected, actual);
}

const wrongArguments = (expected: ExpectedCall, made: Lookup): string[] =>
  Object.entries(expected.args)
    .filter(([name, value]) => !isSame(name, value, made.args[name]))
    .map(([name, value]) => `${name} should be ${JSON.stringify(value)}, not ${JSON.stringify(made.args[name]) ?? "left out"}`);

export function gradeLookups(question: Question, made: Lookup[]): AnswerFinding[] {
  return [...missing(question, made), ...tooEarly(question, made)];
}

function missing(question: Question, made: Lookup[]): AnswerFinding[] {
  let from = 0;
  return question.calls.flatMap((expected, i): AnswerFinding[] => {
    const accepted = i === 0 ? [expected, ...question.or] : [expected];
    const at = made.findIndex((lookup, j) => j >= from && accepted.some((call) => call.tool === lookup.tool && wrongArguments(call, lookup).length === 0));
    if (at >= 0) {
      from = at + 1;
      return [];
    }
    const closest = made.find(({ tool }) => tool === expected.tool);
    return closest
      ? [{ rule: "wrong_argument", detail: `${expected.tool}: ${wrongArguments(expected, closest).join("; ")}` }]
      : [{ rule: "missing_lookup", detail: `${expected.tool} ${JSON.stringify(expected.args)}` }];
  });
}

function tooEarly({ calls, reply }: Question, made: Lookup[]): AnswerFinding[] {
  if (calls.length > 0 || (reply !== "ask" && reply !== "emergency")) return [];
  return made.filter(({ tool }) => !NOT_A_SEARCH.has(tool)).map(({ tool, args }) => ({ rule: "searched_too_early", detail: `${tool} ${JSON.stringify(args)}` }));
}
