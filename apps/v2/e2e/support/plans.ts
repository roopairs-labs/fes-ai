/* The made-up provider of AI plans (packages/backend/convex/aiPlans/standIn.ts).
   Someone signs in with a code, and it waits until a test says what they did
   with it. It keeps what was asked with each code, for a test to read. Once
   connected it answers chats. To a message with OVER_THE_LIMIT in it, it says
   the plan's limit is reached, and with PARTWAY in it, it says so only once
   the answer has started. With TELL_USAGE in it, the answer also says what is
   used of the plan's limits, as ChatGPT's headers do. */

import { failedAnswer, lastAsked, streamedAnswer } from "./responses";

export const PLAN_ANSWER = "Answered on your own plan.";
export const OVER_THE_LIMIT = "past the plan limit";
export const PARTWAY = "stop me partway";
export const TELL_USAGE = "say what is used";

export const PLANS_HOST = "plans.e2e.invalid";
export const PLANS_URL = `https://${PLANS_HOST}`;

export type PlanSignIn = {
  code: string;
  /** What the person did on the provider's page, or what the provider says. */
  says: "approved" | "access_denied" | "expired_token" | "slow_down";
  /** How long each token works. An hour if left out. */
  lifetimeSeconds?: number;
};

type SignIn = Partial<PlanSignIn> & { asked: string[]; tokens: number };

const signIns = new Map<string, SignIn>();

/** How long the next sign-in with a provider takes to start. */
const slowStarts = new Map<string, number>();

export const slowPlanStart = ({ provider, ms }: { provider: string; ms: number }) =>
  void slowStarts.set(provider, ms);

/** Every request made for a code, in order. */
export const askedOfPlans = (code: string | null): string[] => signIns.get(code ?? "")?.asked ?? [];

/** Decides a sign-in that is waiting. */
export function decidePlanSignIn({ code, says, lifetimeSeconds }: PlanSignIn) {
  const signIn = signIns.get(code);
  if (!signIn) throw new Error(`Nobody is signing in with ${code}.`);
  Object.assign(signIn, { says, lifetimeSeconds });
}

export async function answerPlans(request: Request): Promise<Response> {
  const [, provider = "", path] = new URL(request.url).pathname.split("/");
  if (path === "device") {
    const ms = slowStarts.get(provider);
    slowStarts.delete(provider);
    if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
    return start();
  }

  const body = await request.text();
  const form = new URLSearchParams(body);
  const secret =
    form.get("device_code") ??
    form.get("refresh_token") ??
    form.get("token") ??
    (request.headers.get("Authorization") ?? "").replace("Bearer ", "");
  /* Every secret ends with the code it came from. */
  const code = secret.slice(-9);
  const signIn = signIns.get(code);
  if (!signIn) return refusal("invalid_grant");

  switch (path) {
    case "token": {
      if (form.has("refresh_token")) {
        signIn.asked.push("refresh");
        return secret === `refresh-${signIn.tokens}-${code}` ? tokensFor(code, signIn) : refusal("invalid_grant");
      }
      signIn.asked.push("poll");
      return signIn.says === "approved" ? tokensFor(code, signIn) : refusal(signIn.says ?? "authorization_pending");
    }
    case "revoke":
      signIn.asked.push("revoke");
      return new Response(null, { status: 200 });
    case "responses":
      signIn.asked.push("model");
      if (secret !== `access-${signIn.tokens}-${code}`) return refusal("invalid_token", 401);
      return answerChat(lastAsked(body));
    default:
      signIn.asked.push("model");
      return Response.json({ ok: secret === `access-${signIn.tokens}-${code}` });
  }
}

function start(): Response {
  const letters = crypto.randomUUID().slice(0, 8).toUpperCase();
  const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
  signIns.set(code, { asked: [], tokens: 0 });
  return Response.json({
    device_code: `device-${code}`,
    user_code: code,
    verification_uri: `${PLANS_URL}/activate`,
    interval: 5,
    expires_in: 900,
  });
}

/** Each refresh token works once, as real ones do. */
function tokensFor(code: string, signIn: SignIn): Response {
  signIn.tokens += 1;
  return Response.json({
    access_token: `access-${signIn.tokens}-${code}`,
    refresh_token: `refresh-${signIn.tokens}-${code}`,
    expires_in: signIn.lifetimeSeconds ?? 3600,
    plan: "Plus",
  });
}

const refusal = (error: string, status = 400) => Response.json({ error }, { status });

function answerChat(message: string): Response {
  if (message.includes(OVER_THE_LIMIT)) return limitReached();
  if (message.includes(PARTWAY)) return failedAnswer("usage_limit_reached");
  const answer = streamedAnswer(PLAN_ANSWER);
  if (message.includes(TELL_USAGE)) tellUsage(answer.headers);
  return answer;
}

/** 40% of a five hour limit and 10% of a weekly one. */
function tellUsage(headers: Headers) {
  const now = Math.floor(Date.now() / 1000);
  for (const [which, used, minutes, resetsIn] of [
    ["primary", 40, 300, 3600],
    ["secondary", 10, 10_080, 86_400],
  ] as const) {
    headers.set(`x-codex-${which}-used-percent`, String(used));
    headers.set(`x-codex-${which}-window-minutes`, String(minutes));
    headers.set(`x-codex-${which}-reset-at`, String(now + resetsIn));
  }
}

/** ChatGPT's answer once a plan is used up, with when it starts again. */
const limitReached = () =>
  Response.json(
    { error: { type: "usage_limit_reached", resets_at: Math.floor(Date.now() / 1000) + 3600 } },
    { status: 429 },
  );
