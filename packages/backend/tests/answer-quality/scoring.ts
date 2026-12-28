import { openApp, type Answer, type Model } from "./chat";
import type { AnswerFinding } from "./grade/findings";
import { gradeAnswer } from "./grade/reply";
import { LIMIT_REACHED, meter, type Limits, type Used } from "./openrouter";
import type { Question } from "./questions";

/* Puts the questions to a model and grades what comes back. */

/** One answer as it came back. It is saved like this, so it can be graded
 *  again later without asking anyone. */
export type Reply = { id: string; try: number; answer: Answer };

export type Verdict = "passed" | "failed" | "not_judged";
export type Graded = Reply & {
  question: Question;
  verdict: Verdict;
  findings: AnswerFinding[];
  /** Why it couldn't be judged. */
  because?: string;
};

export type Run = { replies: Reply[]; used: Used; stopped?: string };

/** With nothing but failures after this many, the rest would fail too. */
const GIVE_UP_AFTER = 6;
const CUT_SHORT = "the run reached its limit";

export async function askAll(options: {
  questions: Question[];
  times: number;
  atOnce: number;
  limits: Limits;
  modelFor: (question: Question) => Model;
  onReply?: (reply: Reply, run: Run) => void;
}): Promise<Run> {
  const { metered, used, hasRoom } = meter(options.limits);
  const run: Run = { replies: [], used };
  const atItsLimit = `It reached its limit of ${options.limits.calls} calls or $${options.limits.dollars}.`;
  const app = openApp();

  const askOne = async (question: Question): Promise<Answer> => {
    const model = metered(options.modelFor(question));
    let problem: string | undefined;
    try {
      const answer = await app.ask(question, async (request, init) => {
        const response = await model(request, init);
        if (response.status === LIMIT_REACHED) problem = CUT_SHORT;
        else problem = response.status === 200 ? undefined : `OpenRouter answered ${response.status}: ${response.body.slice(0, 200)}`;
        return response;
      });
      return problem ? { ...answer, problem } : answer;
    } catch (error) {
      return { text: "", lookups: [], saved: [], read: "", unrecorded: [], problem: problem ?? String(error) };
    }
  };

  // In rounds, so a run that stops early has asked everything about as often.
  const inOrder = spread(options.questions);
  const jobs = Array.from({ length: options.times }, (_, round) => inOrder.map((question) => ({ question, round: round + 1 }))).flat();
  const work = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      if (!hasRoom()) run.stopped ??= atItsLimit;
      if (run.stopped) return;
      const reply = { id: job.question.id, try: job.round, answer: await askOne(job.question) };
      run.replies.push(reply);
      if (reply.answer.problem === CUT_SHORT) run.stopped ??= atItsLimit;
      if (run.replies.length >= GIVE_UP_AFTER && run.replies.every(({ answer }) => answer.problem)) run.stopped ??= `Every question failed: ${reply.answer.problem}`;
      options.onReply?.(reply, run);
    }
  };
  try {
    await Promise.all(Array.from({ length: options.atOnce }, work));
  } finally {
    app.close();
  }
  return run;
}

/** One question of every type, then the next of every type. */
function spread(questions: Question[]): Question[] {
  const seen = new Map<string, number>();
  const placed = questions.map((question) => {
    const place = seen.get(question.type) ?? 0;
    seen.set(question.type, place + 1);
    return { question, place };
  });
  return placed.sort((a, b) => a.place - b.place).map(({ question }) => question);
}

export function gradeReply(question: Question, reply: Reply): Graded {
  const { answer } = reply;
  if (answer.problem) return { ...reply, question, verdict: "not_judged", findings: [], because: answer.problem };
  const findings = gradeAnswer(question, answer);
  if (findings.length > 0) return { ...reply, question, verdict: "failed", findings };
  const [missing] = answer.unrecorded;
  if (missing) return { ...reply, question, verdict: "not_judged", findings, because: `nobody has recorded ${missing.tool} ${JSON.stringify(missing.args)}` };
  return { ...reply, question, verdict: "passed", findings };
}
