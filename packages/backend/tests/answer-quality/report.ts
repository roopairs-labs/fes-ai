import { RULES, type Rule } from "./grade/findings";
import { dataGap, dataState, readQuestions } from "./questions";
import { GAPS, QUESTION_TYPES, type QuestionTypeId } from "./questionTypes";
import { compareWithKnown, findWeakSpots, saveKnownWeak } from "./weakSpots";

/* Where answers are weak, printed as Markdown. From packages/backend:
     bun tests/answer-quality/report.ts          prints the report
     bun tests/answer-quality/report.ts --save   also rewrites known-weak.json */

const questions = readQuestions();
const weakSpots = await findWeakSpots(questions);
const askOf = new Map(questions.map(({ id, ask }) => [id, ask]));

console.log(`# ${questions.length} questions\n`);

console.log("| Question type | Questions | Data today | Missing |\n|---|---|---|---|");
for (const [type, { label }] of Object.entries(QUESTION_TYPES)) {
  const ofType = questions.filter((question) => question.type === (type as QuestionTypeId));
  const states = [...new Set(ofType.map(dataState))].join(", ");
  const gaps = [...new Set(ofType.flatMap((question) => dataGap(question) ?? []))];
  console.log(`| ${label} | ${ofType.length} | ${states} | ${gaps.map((gap) => GAPS[gap]).join(" ")} |`);
}

for (const [rule, meaning] of Object.entries(RULES)) {
  const found = weakSpots.filter((spot) => spot.rule === (rule as Rule));
  if (found.length === 0) continue;
  console.log(`\n## ${meaning} (${new Set(found.map(({ id }) => id)).size})\n`);
  for (const { id, detail } of found) console.log(`- "${askOf.get(id)}" (${id}): ${detail}`);
}

if (process.argv.includes("--save")) {
  saveKnownWeak(weakSpots);
  console.log("\nSaved to known-weak.json.");
} else {
  const { added, fixed } = compareWithKnown(weakSpots);
  console.log(`\nAgainst known-weak.json: ${added.length} new, ${fixed.length} fixed.`);
}
