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

/* Signing in to Grok with a code (RFC 8628), and what its API says about a
   person's plan. */

const AUTH = "https://auth.x.ai";
const CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const SCOPE = "openid profile email offline_access grok-cli:access api:access";
/** How every request says who is asking. */
const APP = "fes_ai";
const HOUR_MS = 60 * 60_000;
export const GROK_API = "https://api.x.ai/v1";
const MAX_MODELS = 30;
const MAX_NAME = 80;

type Body = Record<string, unknown>;
type Answer = { status: number; ok: boolean; body: Body };

const isBody = (value: unknown): value is Body =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const positive = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

async function post(path: string, fields: Record<string, string>, signal: AbortSignal): Promise<Answer | null> {
  try {
    const response = await fetch(`${AUTH}/oauth2/${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": APP,
      },
      body: new URLSearchParams(fields).toString(),
      redirect: "manual",
      signal,
    });
    const answer = await readJsonCapped(response).catch(() => null);
    return { status: response.status, ok: response.ok, body: isBody(answer) ? answer : {} };
  } catch {
    return null;
  }
}

/** A missing refresh token is left out, so that the last one is kept. */
function readTokens({ access_token, refresh_token, expires_in }: Body): PlanTokens | null {
  const accessToken = text(access_token);
  if (!accessToken) return null;
  const refreshToken = text(refresh_token);
  const seconds = positive(expires_in);
  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt: Date.now() + (seconds ? seconds * 1000 : HOUR_MS),
  };
}

function whyNotYet({ status, body }: Answer): SignInAnswer {
  switch (body.error) {
    case "authorization_pending":
      return { kind: "waiting" };
    case "slow_down":
      return { kind: "slow_down" };
    case "access_denied":
    case "authorization_denied":
      return { kind: "denied" };
    case "expired_token":
      return { kind: "expired" };
    default:
      return { kind: status === 429 ? "slow_down" : "no_answer" };
  }
}

/** An error's name and words, in either of the shapes the API uses. */
function errorText(body: unknown): string {
  if (!isBody(body)) return "";
  const { code, error } = body;
  const parts = isBody(error) ? [error.code, error.type, error.message] : [code, error];
  return parts.map((part) => text(part) ?? "").join(" ").toLowerCase();
}

/** A refused token comes as a 403, which otherwise means "not allowed". */
const BAD_TOKEN = /unauthenticated:bad-credentials|access token could not be validated/;
const USED_UP = /free-usage-exhausted|spending.limit|run out of credits|used all available credits|usage (limit reached|balance exhausted)/;
const NOT_IN_PLAN = /grok subscription|out of available resources/;

/** When a `Retry-After` header says to come back, in either of its forms. */
function retryAt(headers: Headers): number | undefined {
  const after = headers.get("Retry-After");
  if (!after) return undefined;
  const seconds = Number(after);
  const at = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(after);
  return at > Date.now() ? at : undefined;
}

/** "grok-4.7-fast" as people would write it. */
const modelName = (id: string) =>
  id
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .slice(0, MAX_NAME);

function readModel(entry: unknown): (PlanModel & { created: number }) | null {
  if (!isBody(entry)) return null;
  const id = text(entry.id);
  /* The multi-agent models can't call our tools. */
  if (!id || !/^[\w.-]{1,80}$/.test(id) || id.includes("multi-agent")) return null;
  const { input_modalities: takes, output_modalities: gives, capabilities, created } = entry;
  if (Array.isArray(gives) && !gives.includes("text")) return null;
  const efforts = isBody(capabilities) ? list(capabilities.reasoning_effort) : [];
  return {
    id,
    name: modelName(id),
    vision: list(takes).includes("image"),
    reasoning: efforts.includes("low") && efforts.includes("medium"),
    created: positive(created) ?? 0,
  };
}

export const grok: PlanProvider = {
  apiOrigin: new URL(GROK_API).origin,

  async startSignIn() {
    const answer = await post(
      "device/code",
      { client_id: CLIENT_ID, scope: SCOPE, referrer: APP },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    if (!answer?.ok) return null;
    const { device_code, user_code, verification_uri, verification_uri_complete, interval, expires_in } =
      answer.body;
    const deviceCode = text(device_code);
    const userCode = text(user_code);
    /* The complete one carries the code, so the person only has to approve. */
    const verificationUrl = text(verification_uri_complete) ?? text(verification_uri);
    const lasts = positive(expires_in);
    if (!deviceCode || !userCode || !verificationUrl || !lasts) return null;
    return {
      deviceCode,
      userCode,
      verificationUrl,
      intervalMs: Math.max(MIN_POLL_INTERVAL_MS, (positive(interval) ?? 0) * 1000),
      expiresAt: Date.now() + lasts * 1000,
    };
  },

  async pollSignIn(deviceCode) {
    const answer = await post(
      "token",
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        client_id: CLIENT_ID,
        device_code: deviceCode,
      },
      AbortSignal.timeout(POLL_TIMEOUT_MS),
    );
    if (!answer) return { kind: "no_answer" };
    if (!answer.ok) return whyNotYet(answer);
    const tokens = readTokens(answer.body);
    return tokens ? { kind: "approved", tokens } : { kind: "no_answer" };
  },

  async refresh(refreshToken) {
    const answer = await post(
      "token",
      { grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: refreshToken },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    if (!answer) return { kind: "no_answer" };
    if (!answer.ok) {
      /* Only the token's own refusals end a sign-in. A client that is turned
         away keeps everyone's, for when it is let back in. */
      const { error } = answer.body;
      return { kind: error === "invalid_grant" || error === "invalid_token" ? "refused" : "no_answer" };
    }
    const tokens = readTokens(answer.body);
    return tokens ? { kind: "refreshed", tokens } : { kind: "no_answer" };
  },

  async revoke(token, secret) {
    const answer = await post(
      "revoke",
      { token, token_type_hint: `${secret}_token`, client_id: CLIENT_ID },
      AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    );
    return answer?.ok === true;
  },

  requestHeaders: () => ({ "User-Agent": APP }),

  refusesToken: (status, body) => status === 403 && BAD_TOKEN.test(errorText(body)),

  readRefusal(status, body, headers) {
    if (status !== 402 && status !== 403 && status !== 429) return null;
    const said = errorText(body);
    if (status === 402 || USED_UP.test(said)) {
      const until = retryAt(headers);
      return { kind: "limit_reached", ...(until ? { until } : {}) };
    }
    return status === 403 && NOT_IN_PLAN.test(said) ? { kind: "not_included" } : null;
  },

  async listModels(send) {
    const response = await send(`${GROK_API}/language-models`, {
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    const body = response.ok ? await readJsonCapped(response).catch(() => null) : null;
    if (!isBody(body) || !Array.isArray(body.models)) return null;
    return body.models
      .map(readModel)
      .filter((model) => model !== null)
      .sort((a, b) => b.created - a.created)
      .slice(0, MAX_MODELS)
      .map(({ created: _, ...model }) => model);
  },
};
