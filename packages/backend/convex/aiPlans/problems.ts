import { planName } from "./providers";
import type { AiPlanProvider } from "./tables";

/** Why a plan can't be used right now. */
export type PlanProblem =
  | "off"
  | "not_connected"
  | "needs_reconnect"
  /** Signed in again since the reply started. */
  | "reconnected"
  | "limit_reached"
  | "not_included"
  | "no_answer";

const MESSAGES: Record<PlanProblem, (name: string) => string> = {
  off: (name) => `${name} plans are turned off for now.`,
  not_connected: (name) => `Your ${name} plan isn't connected.`,
  needs_reconnect: (name) => `Sign in to your ${name} plan again in Settings > Models.`,
  reconnected: (name) => `Your ${name} plan was connected again during this reply. Try again.`,
  limit_reached: (name) => `Your ${name} plan has reached its limit.`,
  not_included: (name) => `Your ${name} plan doesn't include this.`,
  no_answer: (name) => `We couldn't reach ${name}. Try again in a moment.`,
};

export class PlanError extends Error {
  constructor(
    readonly provider: AiPlanProvider,
    readonly problem: PlanProblem,
  ) {
    super(MESSAGES[problem](planName(provider)));
    this.name = "PlanError";
  }
}
