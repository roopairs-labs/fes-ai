import type { AiPlanProvider } from "./tables";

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
  revoke?(token: string): Promise<boolean>;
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
