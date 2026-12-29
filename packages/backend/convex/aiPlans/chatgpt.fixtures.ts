import { vi } from "vitest";

/* ChatGPT as far as chatgpt.ts goes, answering as a test tells it to. The
   shapes are the ones OpenAI's own open source client reads. */

const encode = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** An access token that says whose it is. The odd name makes base64 use the
 *  letters that differ in a token. */
export const accessToken = (tag: string, claims: Record<string, unknown> = {}) =>
  `secret-${encode({ alg: "none" })}.${encode({
    name: "\u00ff\u00fe?>~",
    tag,
    "https://api.openai.com/auth": { chatgpt_account_id: `account-${tag}`, chatgpt_plan_type: "plus" },
    ...claims,
  })}.x`;

export const refusal = (status: number, code: string) =>
  Response.json({ error: { message: "No.", type: "invalid_request_error", param: null, code } }, { status });

export const modelEntry = (slug: string, more: Record<string, unknown> = {}) => ({
  slug,
  display_name: slug.toUpperCase(),
  visibility: "list",
  priority: 1,
  supported_reasoning_levels: [{ effort: "low", description: "" }],
  input_modalities: ["text", "image"],
  base_instructions: "long",
  ...more,
});

type Asked = { address: string; body: string; headers: Headers };

/** Answers each address with what the test put there. */
export function startChatgpt(answers: Record<string, (asked: Asked) => Response | Promise<Response>>) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const request = { address: url.host + url.pathname, body: String(init?.body ?? ""), headers: new Headers(init?.headers) };
    asked.push(request);
    const answer = answers[request.address];
    if (!answer) throw new Error(`Nothing here answers for ${request.address}.`);
    return await answer(request);
  }));
  return asked;
}

export const ADDRESS = {
  userCode: "auth.openai.com/api/accounts/deviceauth/usercode",
  poll: "auth.openai.com/api/accounts/deviceauth/token",
  token: "auth.openai.com/oauth/token",
  revoke: "auth.openai.com/oauth/revoke",
  responses: "chatgpt.com/backend-api/codex/responses",
  models: "chatgpt.com/backend-api/codex/models",
} as const;
