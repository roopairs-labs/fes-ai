import { readJsonCapped } from "../inference/urlSafety";
import {
  MIN_POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  type PlanModel,
  type PlanProvider,
  type PlanTokens,
  type SignInAnswer,
} from "./providers";
import type { UsageWindow } from "./tables";

/* Signing in to ChatGPT with a code. Everything about how that works is in
   this file, so another way to sign in only has to replace it. */

const AUTH = "https://auth.openai.com";
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Codes last this long, and the answer doesn't say so. */
const CODE_LASTS_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
export const CHATGPT_API = "https://chatgpt.com/backend-api/codex";
/** The list leaves out models that need a newer client than this. */
const CLIENT_VERSION = "1.0.0";
const MAX_MODELS = 30;
/** More than a plan can report: it goes past 100 when a last reply runs over. */
const MAX_USED_PERCENT = 1_000;
const YEAR_MINUTES = 366 * 24 * 60;
/** Longer than any plan's limit lasts. */
const LONGEST_RESET_MS = 40 * 24 * 60 * 60_000;
const MAX_NAME = 80;
/** Each entry carries long instructions that aren't used here. */
const MAX_LIST_BYTES = 4_000_000;

type Body = Record<string, unknown>;
type Answer = { status: number; ok: boolean; body: Body };

const isBody = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

async function post(path: string, body: Body | URLSearchParams, signal: AbortSignal): Promise<Answer | null> {
  const isForm = body instanceof URLSearchParams;
  try {
    const response = await fetch(`${AUTH}${path}`, {
      method: "POST",
      headers: { "Content-Type": isForm ? "application/x-www-form-urlencoded" : "application/json" },
      body: isForm ? body.toString() : JSON.stringify(body),
      redirect: "manual",
      signal,
    });
    const answer = await readJsonCapped(response).catch(() => null);
    return { status: response.status, ok: response.ok, body: isBody(answer) ? answer : {} };
  } catch {
    return null;
  }
}

/** The error's name, wherever the answer keeps it. */
function errorCode({ body }: Answer): string {
  const { error } = body;
  return (text(isBody(error) ? error.code : error) ?? text(body.code) ?? "").toLowerCase();
}

type Claims = { accountId?: string; plan?: string; expiresAt?: number };

/** What a token says about itself. It isn't checked, because it came straight
 *  from the provider and only the provider acts on it. */
export function readClaims(token: string): Claims {
  try {
    const payload = token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(atob(payload)) as Body;
    const account = claims["https://api.openai.com/auth"];
    return {
      ...(isBody(account)
        ? { accountId: text(account.chatgpt_account_id), plan: text(account.chatgpt_plan_type) }
        : {}),
      expiresAt: typeof claims.exp === "number" ? claims.exp * 1000 : undefined,
    };
  } catch {
    return {};
  }
}

function readTokens({ access_token, refresh_token, expires_in }: Body): PlanTokens | null {
  const accessToken = text(access_token);
  if (!accessToken) return null;
  const { accountId, expiresAt } = readClaims(accessToken);
  /* No model request works without the account. */
  if (!accountId) return null;
  return {
    accessToken,
    refreshToken: text(refresh_token),
    expiresAt: typeof expires_in === "number" ? Date.now() + expires_in * 1000 : (expiresAt ?? Date.now() + HOUR_MS),
  };
}

/** "plus" as people know it. */
const planLabel = (plan: string | undefined) =>
  plan && /^[a-z]{1,20}$/.test(plan) ? plan[0]!.toUpperCase() + plan.slice(1) : undefined;

/** A code that is still waiting, and one that never existed or is over, can come
 *  with the same status, so the error's name decides. */
function whyNotYet(answer: Answer): SignInAnswer {
  const code = errorCode(answer);
  if (code === "slow_down" || answer.status === 429) return { kind: "slow_down" };
  if (code.includes("denied")) return { kind: "denied" };
  if (code.includes("expired") || code === "deviceauth_not_found") return { kind: "expired" };
  if (answer.status !== 403 && answer.status !== 404 && !code.includes("pending")) return { kind: "no_answer" };
  return { kind: "waiting" };
}

function readModel(entry: unknown): (PlanModel & { rank: number }) | null {
  if (!isBody(entry) || entry.visibility !== "list") return null;
  const id = text(entry.slug);
  if (!id || !/^[\w.-]{1,80}$/.test(id)) return null;
  const { input_modalities: takes, supported_reasoning_levels: levels, priority } = entry;
  return {
    id,
    name: (text(entry.display_name) ?? id).slice(0, MAX_NAME),
    vision: !Array.isArray(takes) || takes.includes("image"),
    reasoning: Array.isArray(levels) && levels.length > 0,
    rank: typeof priority === "number" ? priority : Number.MAX_SAFE_INTEGER,
  };
}

/** A header holding a plain number from `min` to `max`. */
function numberIn(headers: Headers, name: string, min: number, max: number): number | undefined {
  const value = headers.get(name);
  if (value === null || !/^\d{1,12}(\.\d{1,6})?$/.test(value)) return undefined;
  const number = Number(value);
  return number >= min && number <= max ? number : undefined;
}

/* The names and their meaning are the ones OpenAI's own client reads:
   github.com/openai/codex, codex-rs/codex-api/src/rate_limits.rs. */
function readWindow(headers: Headers, which: "primary" | "secondary"): UsageWindow | null {
  const prefix = `x-codex-${which}`;
  const used = numberIn(headers, `${prefix}-used-percent`, 0, MAX_USED_PERCENT);
  /* In seconds since 1970. */
  const now = Date.now();
  const reset = numberIn(headers, `${prefix}-reset-at`, now / 1000, (now + LONGEST_RESET_MS) / 1000);
  if (used === undefined || reset === undefined) return null;
  const minutes = numberIn(headers, `${prefix}-window-minutes`, 1, YEAR_MINUTES);
  return {
    usedPercent: Math.round(used),
    resetsAt: Math.round(reset * 1000),
    ...(minutes === undefined ? {} : { windowMinutes: Math.round(minutes) }),
  };
}

/** Refresh tokens that will never work again. */
const REFUSED = new Set([
  "invalid_grant",
  "refresh_token_expired",
  "refresh_token_reused",
  "refresh_token_invalidated",
]);

export const chatgpt: PlanProvider = {
  apiOrigin: "https://chatgpt.com",

  async startSignIn() {
    const answer = await post(
      "/api/accounts/deviceauth/usercode",
      { client_id: CLIENT_ID },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    if (!answer?.ok) return null;
    const id = text(answer.body.device_auth_id);
    const userCode = text(answer.body.user_code) ?? text(answer.body.usercode);
    if (!id || !userCode) return null;
    /* The seconds come as text. */
    const seconds = Number(answer.body.interval);
    return {
      deviceCode: JSON.stringify({ id, userCode }),
      userCode,
      verificationUrl: `${AUTH}/codex/device`,
      intervalMs: Math.max(MIN_POLL_INTERVAL_MS, Number.isFinite(seconds) ? seconds * 1000 : 0),
      expiresAt: Date.now() + CODE_LASTS_MS,
    };
  },

  async pollSignIn(deviceCode) {
    /* One limit for both requests, so two polls never overlap. */
    const signal = AbortSignal.timeout(POLL_TIMEOUT_MS);
    const { id, userCode } = JSON.parse(deviceCode) as { id: string; userCode: string };
    const answer = await post(
      "/api/accounts/deviceauth/token",
      { device_auth_id: id, user_code: userCode },
      signal,
    );
    if (!answer) return { kind: "no_answer" };
    if (!answer.ok) return whyNotYet(answer);
    const code = text(answer.body.authorization_code);
    const verifier = text(answer.body.code_verifier);
    if (!code || !verifier) return { kind: "no_answer" };

    const exchanged = await post(
      "/oauth/token",
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code,
        code_verifier: verifier,
        redirect_uri: `${AUTH}/deviceauth/callback`,
      }),
      signal,
    );
    const tokens = exchanged?.ok ? readTokens(exchanged.body) : null;
    if (!tokens) return { kind: "no_answer" };
    return { kind: "approved", tokens, label: planLabel(readClaims(tokens.accessToken).plan) };
  },

  async refresh(refreshToken) {
    const answer = await post(
      "/oauth/token",
      { client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: refreshToken },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    if (!answer) return { kind: "no_answer" };
    if (!answer.ok) {
      const isOver = answer.status === 401 || REFUSED.has(errorCode(answer));
      return { kind: isOver ? "refused" : "no_answer" };
    }
    const tokens = readTokens(answer.body);
    return tokens ? { kind: "refreshed", tokens } : { kind: "no_answer" };
  },

  async revoke(token, secret) {
    const answer = await post(
      "/oauth/revoke",
      secret === "refresh"
        ? { token, token_type_hint: "refresh_token", client_id: CLIENT_ID }
        : { token, token_type_hint: "access_token" },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    return answer?.ok === true;
  },

  requestHeaders(accessToken) {
    const { accountId } = readClaims(accessToken);
    return { originator: "fes_ai", ...(accountId ? { "chatgpt-account-id": accountId } : {}) };
  },

  readUsage(headers) {
    return (["primary", "secondary"] as const)
      .map((which) => readWindow(headers, which))
      .filter((window) => window !== null);
  },

  readRefusal(status, body) {
    const error = isBody(body) && isBody(body.error) ? body.error : null;
    if (status !== 429 || !error) return null;
    if (error.type === "usage_not_included") return { kind: "not_included" };
    if (error.type !== "usage_limit_reached") return null;
    const { resets_at: at } = error;
    return { kind: "limit_reached", ...(typeof at === "number" ? { until: at * 1000 } : {}) };
  },

  async listModels(send) {
    const response = await send(`${CHATGPT_API}/models?client_version=${CLIENT_VERSION}`, {
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    const body = response.ok ? await readJsonCapped(response, MAX_LIST_BYTES).catch(() => null) : null;
    if (!isBody(body) || !Array.isArray(body.models)) return null;
    return body.models
      .map(readModel)
      .filter((model) => model !== null)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_MODELS)
      .map(({ rank: _, ...model }) => model);
  },
};
