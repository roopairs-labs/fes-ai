import { isPlanProvider, planName } from "./providers";
import type { AiPlanProvider } from "./tables";

/** Why a plan can't be used right now. */
export type PlanProblem =
  | "off"
  | "not_connected"
  | "needs_reconnect"
  /** Signed in again since the reply started. */
  | "reconnected"
  | "paused"
  | "workspace_off"
  | "limit_reached"
  | "not_included"
  | "no_answer";

const PROBLEMS: Record<PlanProblem, (name: string) => string> = {
  off: (name) => `${name} plans are turned off for now.`,
  not_connected: (name) => `Your ${name} plan isn't connected.`,
  needs_reconnect: (name) => `Sign in to your ${name} plan again in Settings > Models.`,
  reconnected: (name) => `Your ${name} plan was connected again during this reply. Try again.`,
  paused: (name) => `Your ${name} plan is paused.`,
  workspace_off: (name) => `Your workspace turned off using your own ${name} plan.`,
  limit_reached: (name) => `Your ${name} plan has reached its limit.`,
  not_included: (name) => `Your ${name} plan doesn't include this.`,
  no_answer: (name) => `We couldn't reach ${name}. Try again in a moment.`,
};

export const planProblemMessage = (provider: AiPlanProvider, problem: PlanProblem) =>
  PROBLEMS[problem](planName(provider));

/* Smuggled through an errored assistant message's content, as in
   "__AI_PLAN__:limit_reached:chatgpt". The web app (lib/messages.ts) reads it
   and says what to do about it. */
export const AI_PLAN_SENTINEL_PREFIX = "__AI_PLAN__:";

export const planSentinel = (provider: AiPlanProvider, problem: PlanProblem) =>
  `${AI_PLAN_SENTINEL_PREFIX}${problem}:${provider}`;

export function readPlanSentinel(
  content: string,
): { problem: PlanProblem; provider: AiPlanProvider } | null {
  if (!content.startsWith(AI_PLAN_SENTINEL_PREFIX)) return null;
  const [problem, provider] = content.slice(AI_PLAN_SENTINEL_PREFIX.length).split(":");
  if (!problem || !Object.hasOwn(PROBLEMS, problem) || !provider || !isPlanProvider(provider)) return null;
  return { problem: problem as PlanProblem, provider };
}

export class PlanError extends Error {
  constructor(
    readonly provider: AiPlanProvider,
    readonly problem: PlanProblem,
  ) {
    super(planProblemMessage(provider, problem));
    this.name = "PlanError";
  }
}
