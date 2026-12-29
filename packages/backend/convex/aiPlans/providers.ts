import type { AiPlanProvider, Revocable, UsageWindow } from "./tables";

/* What a provider has to do for its plan to be connected and used. None of
   these ever throws for something the provider said, puts a token in an error,
   or logs one. */

export type PlanTokens = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
};

export type SignInCode = {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  intervalMs: number;
  expiresAt: number;
};

export type SignInAnswer =
  | { kind: "waiting" }
  /** Asked too often. */
  | { kind: "slow_down" }
  | { kind: "approved"; tokens: PlanTokens; label?: string }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "no_answer" };

export type RefreshAnswer =
  | { kind: "refreshed"; tokens: PlanTokens }
  /** The sign-in is over: only signing in again helps. */
  | { kind: "refused" }
  | { kind: "no_answer" };

/** Why the plan can't take this request. `until` is when its limit ends. */
export type PlanRefusal = { kind: "limit_reached"; until?: number } | { kind: "not_included" };

/** A model the person's plan can use. */
export type PlanModel = { id: string; name: string; vision: boolean; reasoning: boolean };

export type PlanProvider = {
  /** The one place its tokens may be sent with a model request. */
  apiOrigin: string;
  /** Null when the provider gave no usable answer. */
  startSignIn(): Promise<SignInCode | null>;
  /** Answers within POLL_TIMEOUT_MS, so two polls never overlap. */
  pollSignIn(deviceCode: string): Promise<SignInAnswer>;
  /** Answers within REFRESH_TIMEOUT_MS, well inside a lease (refresh.ts). */
  refresh(refreshToken: string): Promise<RefreshAnswer>;
  /** Whether it's done. Left out when the provider can't revoke. */
  revoke?(token: string, secret: Revocable): Promise<boolean>;
  /** What a model request needs besides the token. */
  requestHeaders?(accessToken: string): Record<string, string>;
  /** Whether a failed model request turned the token down without saying 401. */
  refusesToken?(status: number, body: unknown): boolean;
  /** Reads a failed model request. Null when it isn't about the plan. */
  readRefusal?(status: number, body: unknown, headers: Headers): PlanRefusal | null;
  /** What an answer's headers say is used. Left out when the provider never
   *  says. Only ever numbers that make sense. */
  readUsage?(headers: Headers): UsageWindow[];
  /** What the plan can use, best first. Null without a usable answer. */
  listModels?(send: typeof fetch): Promise<PlanModel[] | null>;
};

export const POLL_TIMEOUT_MS = 4_000;
export const MIN_POLL_INTERVAL_MS = 5_000;
export const REFRESH_TIMEOUT_MS = 10_000;

const PLAN_NAMES: Record<AiPlanProvider, string> = {
  chatgpt: "ChatGPT",
  grok: "Grok",
  claude: "Claude",
};

export const planName = (provider: AiPlanProvider) => PLAN_NAMES[provider];

export const isPlanProvider = (name: string): name is AiPlanProvider => Object.hasOwn(PLAN_NAMES, name);
