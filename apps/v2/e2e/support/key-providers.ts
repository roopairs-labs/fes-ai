/* The made-up OpenAI and Anthropic. They are asked which models a key can list
   (packages/backend/convex/modelKeys/listModels.ts), and OpenAI is asked for
   chat answers. A made-up key says how it fares, as OpenRouter's does
   (model.ts). */

import { PROVIDER_WORDS, streamedAnswer } from "./responses";

export const KEY_ANSWER = "Answered on your own key.";

export const OPENAI_HOST = "api.openai.com";
export const ANTHROPIC_HOST = "api.anthropic.com";

const checkedKeys = new Set<string>();

/** One with "refused" in it is turned down, one with "outage" gets no real
 *  answer, one with "restricted" may not list models, and any other works. One
 *  with both of the first two gets no real answer the first time and is turned
 *  down after that, so no two tests can use the same one. */
export function answerKeyProvider(request: Request): Response {
  const { pathname } = new URL(request.url);
  const key = request.headers.get("authorization") ?? "";
  if (pathname === "/v1/responses") return answerChat(key);
  if (pathname !== "/v1/models") return refusal(404, "No stand-in for this.");
  const first = !checkedKeys.has(key);
  checkedKeys.add(key);
  const refused = key.includes("refused");
  if (key.includes("outage") && (first || !refused)) return refusal(503, "The provider is down.");
  if (refused) return refusal(401, "Incorrect API key provided.");
  if (key.includes("restricted")) return refusal(403, "Missing scopes: api.model.read");
  return Response.json({ data: [{ id: "a-model" }] });
}

/** These keys list their models and then fail at a chat: one with "no-chats"
 *  in it is turned down, and one with "unpaid" is out of money. */
function answerChat(key: string): Response {
  if (key.includes("no-chats")) return refusal(401, "Incorrect API key provided.");
  if (!key.includes("unpaid")) return streamedAnswer(KEY_ANSWER);
  const code = "insufficient_quota";
  return Response.json({ error: { type: code, code, message: PROVIDER_WORDS } }, { status: 429 });
}

const refusal = (status: number, message: string) => Response.json({ error: { message } }, { status });
