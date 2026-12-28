import { z } from "zod";

import { withBuiltinSkills } from "../../../convex/builtinSkills";
import { buildSystemPrompt } from "../../../convex/prompts";
import { historyText, playCalls, type PlayedCall } from "../play";
import { dataState, type Question } from "../questions";
import { questionType } from "../questionTypes";
import type { Finding } from "./findings";
import { gradeResults, unrecorded } from "./results";

/* Grades what the app does with a right lookup. The question file says what
   the model should look up; this runs those lookups through the real tools
   and checks that the request is valid, that nothing the user said is lost on
   the way, and that the answer comes back in a form the model can read. If it
   fails here, no model can get the question right. */

export const SYSTEM_PROMPT = buildSystemPrompt({ search: false, now: 0, skills: withBuiltinSkills([]) });

export async function gradeApp(question: Question): Promise<Finding[]> {
  const played = await playCalls(question.calls, [...question.before.map(({ ask }) => ask), question.ask]);
  return [
    ...played.flatMap(gradeLookup),
    ...hiddenFacts(question, played),
    ...(await forgotten(question)),
    ...missingRule(question, played),
    ...gradeResults(question, played),
  ];
}

/** Whether the model can ask for this, and whether the directory gets all of it. */
export function gradeLookup(call: PlayedCall): Finding[] {
  return [...notOffered(call), ...refused(call), ...lostDetails(call)];
}

function notOffered({ tool, input, schema }: PlayedCall): Finding[] {
  const parsed = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]).safeParse(input);
  const issues = parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`.trim());
  /* `type` is free text, so its hint is the only list of values the model has. */
  if (input.type !== undefined && !JSON.stringify(schema.properties?.type).includes(String(input.type))) {
    issues.push(`type "${input.type}" is not in its description`);
  }
  return issues.map((issue) => ({ rule: "not_offered", detail: `${tool}: ${issue}` }));
}

function refused({ tool, requests }: PlayedCall): Finding[] {
  return requests.flatMap((request) =>
    request.refused ? [{ rule: "request_refused" as const, detail: `${tool} ${JSON.stringify(request.args)}: ${request.refused}` }] : [],
  );
}

/** Not directory filters: two prefill the request form, and the app applies the limit itself. */
const KEPT_BACK = new Set(["equipment", "equipmentBrand", "limit"]);

function lostDetails({ tool, input, requests }: PlayedCall): Finding[] {
  const [request] = requests;
  if (!request) return [];
  const sent = JSON.stringify(request.args);
  return Object.entries(input)
    /* With a ZIP, the city only checks that the two agree. */
    .filter(([name]) => !KEPT_BACK.has(name) && !(name === "place" && input.zip))
    /* A brand search takes a ZIP or a state, so a city can only go as its state. */
    .filter(([name, value]) => !(tool === "find_by_brand" && name === "place" && String(value).endsWith(`, ${request.args.state}`)))
    .filter(([, value]) => !sent.includes(JSON.stringify(value)))
    .map(([name, value]) => ({ rule: "detail_lost", detail: `${tool}: ${name} ${JSON.stringify(value)}` }));
}

function hiddenFacts(question: Question, played: PlayedCall[]): Finding[] {
  const holds = (text: string, fact: string) => text.toLowerCase().includes(fact.toLowerCase());
  const read = played.map(({ text }) => text).join("\n");
  const found = JSON.stringify(played.map(({ saved }) => saved));
  return question.facts
    .filter((fact) => !holds(read, fact))
    .map((fact) => ({ rule: "fact_hidden", detail: holds(found, fact) ? fact : `${fact}: ${unrecorded(played) ?? "not in the answer"}` }));
}

async function forgotten(question: Question): Promise<Finding[]> {
  if (question.recalls.length === 0) return [];
  const { text } = await historyText(question.before);
  return question.recalls.filter((name) => !text.includes(name)).map((name) => ({ rule: "results_forgotten", detail: name }));
}

function missingRule(question: Question, played: PlayedCall[]): Finding[] {
  const typeRule = dataState(question) === "yes" ? undefined : questionType(question.type).rule;
  const rule = question.rule ? new RegExp(question.rule, "i") : typeRule;
  if (!rule) return [];
  const playbooks = played.filter(({ tool }) => tool === "load_skill").map(({ text }) => text);
  const isStated = [SYSTEM_PROMPT, ...playbooks].some((text) => rule.test(text));
  return isStated ? [] : [{ rule: "no_rule", detail: `nothing matches ${rule.source}` }];
}
