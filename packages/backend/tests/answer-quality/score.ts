import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { format, parseArgs } from "node:util";

import { MODEL_IDS } from "../../convex/inference/billing";
import type { Limits } from "./openrouter";
import { openRouter } from "./openrouter";
import { readQuestions } from "./questions";
import { scoreReport, summary } from "./scoreReport";
import { askAll, gradeReply, type Reply, type Run } from "./scoring";
import { standIn } from "./standIn";

/* Scores real answers. It asks a real model, so it costs money and never runs
   in a test. How to use it: docs/fes/cloud/answer-quality.md. */

/** What one run may use, unless you say otherwise. */
const DEFAULT_LIMITS: Limits = { calls: 1500, dollars: 2 };

const { values } = parseArgs({
  options: {
    only: { type: "string" },
    type: { type: "string" },
    times: { type: "string", default: "1" },
    calls: { type: "string", default: String(DEFAULT_LIMITS.calls) },
    dollars: { type: "string", default: String(DEFAULT_LIMITS.dollars) },
    "at-once": { type: "string", default: "6" },
    replies: { type: "string" },
    "stand-in": { type: "boolean", default: false },
    out: { type: "string", default: join(import.meta.dir, "results") },
  },
});

const isFree = values["stand-in"] || values.replies !== undefined;
const key = isFree ? "" : (process.env.OPENROUTER_API_KEY ?? "").trim();
if (!isFree && !key) {
  console.error("Set OPENROUTER_API_KEY to an OpenRouter key first, or add --stand-in to try this without one.");
  process.exit(2);
}
/** Everything printed or saved goes through here, so the key can't get out. */
const clean = (text: string) => (key ? text.replaceAll(key, "[key]") : text);
const print = (text: string) => process.stdout.write(`${clean(text)}\n`);

const only = values.only?.split(",");
const questions = readQuestions().filter(({ id, type }) => (!only || only.includes(id)) && (!values.type || type === values.type));
if (questions.length === 0) {
  console.error("No question matches.");
  process.exit(2);
}

const commit = Bun.spawnSync(["git", "log", "-1", "--format=%h, %s"]).stdout.toString().trim();
const model = values.replies ? `Saved replies from ${values.replies}` : values["stand-in"] ? "A stand-in for the model" : MODEL_IDS.Fast;
const folder = join(values.out, new Date().toISOString().slice(0, 23).replace(/[:.]/g, "-"));
mkdirSync(folder, { recursive: true });

const run: Pick<Run, "replies" | "used" | "stopped"> = values.replies ? { replies: readReplies(values.replies), used: { calls: 0, dollars: 0 } } : await ask();
const byId = new Map(questions.map((question) => [question.id, question]));
const graded = run.replies.flatMap((reply) => {
  const question = byId.get(reply.id);
  return question ? [gradeReply(question, reply)] : [];
});
writeFileSync(join(folder, "report.md"), clean(scoreReport(graded, run, { model, code: commit })));
print(`\n${summary(graded, run)}\n\nThe report is ${join(folder, "report.md")}`);
// The app leaves timers running for a minute, so the end has to be said.
process.exit(run.stopped ? 2 : 0);

async function ask(): Promise<Run> {
  const send = globalThis.fetch;
  const add = (name: string, line: string) => appendFileSync(join(folder, name), `${clean(line)}\n`);
  for (const level of ["log", "info", "warn", "error", "debug"] as const) console[level] = (...args: unknown[]) => add("app.log", `${level} ${format(...args)}`);
  print(`Asking ${questions.length} questions. ${model}, on ${commit}`);
  return askAll({
    questions,
    times: Number(values.times),
    atOnce: Number(values["at-once"]),
    limits: { calls: Number(values.calls), dollars: Number(values.dollars) },
    modelFor: values["stand-in"] ? standIn : () => openRouter(key, send),
    onReply(reply, { replies, used }) {
      add("replies.jsonl", JSON.stringify(reply));
      if (replies.length % 25 === 0) print(`${replies.length} answers, ${used.calls} calls, $${used.dollars.toFixed(2)}`);
    },
  });
}

function readReplies(file: string): Reply[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Reply);
}
