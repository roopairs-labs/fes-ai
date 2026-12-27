import type { ActionCtx } from "../_generated/server";

const STREAM_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-cache, no-transform",
  "Content-Type": "text/plain; charset=utf-8",
  Vary: "Origin",
} as const;

// Legacy HTTP entry. Generation is server-driven now — the send/retry
// mutations schedule runAssistantTurn directly, so a POST landing here is a
// stale tab from before the switch. 205 is the "someone else is driving"
// signal those clients have always answered by falling back to the reactive
// stream query, which is what carries every turn these days.
export async function handleStreamAssistant(
  _ctx: ActionCtx,
  _request: Request,
) {
  return new Response("", { status: 205, headers: STREAM_CORS_HEADERS });
}

export function streamAssistantOptionsResponse() {
  return new Response(null, {
    status: 204,
    headers: STREAM_CORS_HEADERS,
  });
}
