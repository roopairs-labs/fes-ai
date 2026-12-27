import { ANSWER_RULES, type AnswerRule } from "./grade/findings";
import type { Question } from "./questions";
import { QUESTION_TYPES, type QuestionTypeId } from "./questionTypes";
import type { Graded, Run, Verdict } from "./scoring";

/* The score as a page to read: how many questions passed, which ones failed,
   and why. */

/** Every try at one question. It fails when one of them did. */
type Asked = { question: Question; tries: Graded[]; failed: Graded[]; verdict: Verdict; isWrong: boolean };

const isWrong = ({ findings }: Graded) => findings.some(({ rule }) => ANSWER_RULES[rule].kind === "wrong");

function byQuestion(graded: Graded[]): Asked[] {
  return [...new Set(graded.map(({ id }) => id))].map((id) => {
    const tries = graded.filter((reply) => reply.id === id);
    const failed = tries.filter(({ verdict }) => verdict === "failed");
    const verdict = failed.length > 0 ? "failed" : tries.some((reply) => reply.verdict === "passed") ? "passed" : "not_judged";
    return { question: tries[0]!.question, tries, failed, verdict, isWrong: failed.some(isWrong) };
  });
}

const count = (asked: Asked[], verdict: Verdict) => asked.filter((each) => each.verdict === verdict).length;
const cell = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
const quote = (text: string) => text.trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
const table = (head: string[], rows: (string | number)[][]) =>
  [head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

export function summary(graded: Graded[], { used, stopped }: Pick<Run, "used" | "stopped">): string {
  const asked = byQuestion(graded);
  const [passed, failed, notJudged] = [count(asked, "passed"), count(asked, "failed"), count(asked, "not_judged")];
  const wrong = asked.filter((each) => each.isWrong).length;
  const share = passed + failed > 0 ? ` (${Math.round((100 * passed) / (passed + failed))}%)` : "";
  return [
    `${passed} of ${passed + failed} questions passed${share}. ${failed} failed, and ${notJudged} couldn't be judged.`,
    `Of the ${failed}, ${wrong} got something wrong and ${failed - wrong} only broke a rule for how a reply reads.`,
    ...(used.calls > 0 ? [`It took ${used.calls} calls and $${used.dollars.toFixed(2)}.`] : []),
    ...(stopped ? [`It stopped early. ${stopped}`] : []),
  ].join("\n");
}

export function scoreReport(graded: Graded[], run: Pick<Run, "used" | "stopped">, about: { model: string; code: string }): string {
  const asked = byQuestion(graded);
  const failed = asked.filter(({ verdict }) => verdict === "failed");
  const section = (title: string, body: string) => (body ? [`## ${title}`, body] : []);
  return [
    "# How FES AI answers",
    `${about.model}, on ${about.code}`,
    summary(graded, run).replaceAll("\n", "\n\n"),
    ...section("Why they failed", failed.length ? reasons(failed) : ""),
    ...section("By type of question", types(asked)),
    ...section("Something is wrong", failed.filter((each) => each.isWrong).map(inFull).join("\n\n")),
    ...section("Only how it reads", failed.filter((each) => !each.isWrong).map(inFull).join("\n\n")),
    ...section("Couldn't be judged", asked.filter(({ verdict }) => verdict === "not_judged").map(({ question, tries }) => `- "${cell(question.ask)}" (${question.id}): ${cell(tries[0]!.because ?? "")}`).join("\n")),
    ...section("Passed", asked.filter(({ verdict }) => verdict === "passed").map(({ question }) => `- "${cell(question.ask)}" (${question.id})`).join("\n")),
  ].join("\n\n") + "\n";
}

/** Each rule that was broken, with the ones that matter most first. */
function reasons(failed: Asked[]): string {
  const rows = (Object.keys(ANSWER_RULES) as AnswerRule[]).flatMap((rule) => {
    const broke = failed.filter((each) => each.failed.some(({ findings }) => findings.some((finding) => finding.rule === rule)));
    return broke.length ? [{ rule, broke }] : [];
  });
  const order = (rule: AnswerRule) => (ANSWER_RULES[rule].kind === "wrong" ? 0 : 1);
  rows.sort((a, b) => order(a.rule) - order(b.rule) || b.broke.length - a.broke.length);
  return table(["Questions", "Why", "For example"], rows.map(({ rule, broke }) => [broke.length, ANSWER_RULES[rule].meaning, `"${cell(broke[0]!.question.ask)}"`]));
}

function types(asked: Asked[]): string {
  const rows = (Object.keys(QUESTION_TYPES) as QuestionTypeId[]).flatMap((type) => {
    const of = asked.filter(({ question }) => question.type === type);
    return of.length ? [[QUESTION_TYPES[type].label, count(of, "passed"), count(of, "failed"), count(of, "not_judged")]] : [];
  });
  return table(["Type", "Passed", "Failed", "Not judged"], rows);
}

/** One question that failed: why, what was looked up, and the reply. */
function inFull({ question, tries, failed }: Asked): string {
  const [first] = failed;
  const why = new Map(failed.flatMap(({ findings }) => findings.map(({ rule, detail }) => [`- ${ANSWER_RULES[rule].meaning.slice(0, -1)}: ${detail}`, true] as const)));
  const earlier = question.before.map(({ ask }) => `"${cell(ask)}"`).join(", ");
  const lookups = first!.answer.lookups.map(({ tool, args }) => `${tool} ${JSON.stringify(args)}`).join(", ");
  return [
    `### "${cell(question.ask)}" (${question.id})`,
    ...(earlier ? [`After ${earlier}.`] : []),
    [...why.keys()].join("\n"),
    ...(tries.length > 1 ? [`${failed.length} of ${tries.length} tries failed. This is the first of them.`] : []),
    lookups ? `It looked up: ${lookups}` : "It looked nothing up.",
    quote(first!.answer.text || "(no text)"),
  ].join("\n\n");
}
