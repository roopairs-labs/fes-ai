import { readJsonCapped } from "../inference/urlSafety";
import { chatgpt } from "./chatgpt";
import {
  MIN_POLL_INTERVAL_MS,
  POLL_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  type PlanModel,
  type PlanProvider,
  type PlanTokens,
} from "./providers";
import type { AiPlanProvider } from "./tables";

/* A made-up provider for tests and for trying the app locally. It signs in
   with a device code (RFC 8628). FES_AI_PLANS_STAND_IN holds its address,
   which has to be one that only exists on this machine, so setting it by
   mistake can't send anything anywhere. */

const HOUR_MS = 60 * 60_000;

/** What every made-up plan can use. The second one can't see or think. */
const MODELS: PlanModel[] = [
  { id: "gpt-5.5", name: "GPT-5.5", vision: true, reasoning: true },
  { id: "gpt-5.5-mini", name: "GPT-5.5 mini", vision: false, reasoning: false },
];

/** Whether every provider is made up here, also when the address is no good. */
export const usesStandIn = () => Boolean(process.env.FES_AI_PLANS_STAND_IN);

function standInUrl(): URL | null {
  const address = process.env.FES_AI_PLANS_STAND_IN;
  if (!address || !URL.canParse(address)) return null;
  const url = new URL(address);
  const { hostname } = url;
  const isLocal =
    hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".invalid");
  return isLocal ? url : null;
}

type Body = Record<string, unknown>;
type Answer = { ok: boolean; body: Body };

export function standInFor(provider: AiPlanProvider): PlanProvider | null {
  const url = standInUrl();
  if (!url) return null;

  const post = async (path: string, fields: Record<string, string>, timeoutMs: number): Promise<Answer | null> => {
    try {
      const response = await fetch(new URL(`/${provider}/${path}`, url), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 500) return null;
      const body = await readJsonCapped(response).catch(() => null);
      return { ok: response.ok, body: isBody(body) ? body : {} };
    } catch {
      return null;
    }
  };

  return {
    apiOrigin: url.origin,
    async startSignIn() {
      const answer = await post("device", {}, REFRESH_TIMEOUT_MS);
      if (!answer?.ok) return null;
      const { device_code, user_code, verification_uri, interval, expires_in } = answer.body;
      if (
        typeof device_code !== "string" ||
        typeof user_code !== "string" ||
        typeof verification_uri !== "string" ||
        typeof expires_in !== "number"
      ) {
        return null;
      }
      return {
        deviceCode: device_code,
        userCode: user_code,
        verificationUrl: verification_uri,
        intervalMs: Math.max(MIN_POLL_INTERVAL_MS, typeof interval === "number" ? interval * 1000 : 0),
        expiresAt: Date.now() + expires_in * 1000,
      };
    },
    async pollSignIn(deviceCode) {
      const answer = await post("token", { grant_type: "device_code", device_code: deviceCode }, POLL_TIMEOUT_MS);
      if (!answer) return { kind: "no_answer" };
      if (answer.ok) {
        const tokens = readTokens(answer.body);
        const { plan } = answer.body;
        return tokens
          ? { kind: "approved", tokens, ...(typeof plan === "string" ? { label: plan } : {}) }
          : { kind: "no_answer" };
      }
      switch (answer.body.error) {
        case "authorization_pending":
          return { kind: "waiting" };
        case "slow_down":
          return { kind: "slow_down" };
        case "access_denied":
          return { kind: "denied" };
        case "expired_token":
          return { kind: "expired" };
        default:
          return { kind: "no_answer" };
      }
    },
    async refresh(refreshToken) {
      const answer = await post(
        "token",
        { grant_type: "refresh_token", refresh_token: refreshToken },
        REFRESH_TIMEOUT_MS,
      );
      if (answer?.body.error === "invalid_grant") return { kind: "refused" };
      const tokens = answer?.ok ? readTokens(answer.body) : null;
      return tokens ? { kind: "refreshed", tokens } : { kind: "no_answer" };
    },
    async revoke(token) {
      const answer = await post("revoke", { token }, REFRESH_TIMEOUT_MS);
      return answer?.ok === true;
    },
    /* It says no the way ChatGPT does, and as ChatGPT it says what is used. */
    readRefusal: chatgpt.readRefusal,
    ...(provider === "chatgpt" ? { readUsage: chatgpt.readUsage } : {}),
    listModels: async () => MODELS,
  };
}

const isBody = (value: unknown): value is Body => typeof value === "object" && value !== null;

function readTokens({ access_token, refresh_token, expires_in }: Body): PlanTokens | null {
  if (typeof access_token !== "string" || !access_token) return null;
  return {
    accessToken: access_token,
    ...(typeof refresh_token === "string" ? { refreshToken: refresh_token } : {}),
    expiresAt: Date.now() + (typeof expires_in === "number" ? expires_in * 1000 : HOUR_MS),
  };
}
