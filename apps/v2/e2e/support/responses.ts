/* An answer as OpenAI's Responses API streams it, which is how a made-up plan
   and a made-up OpenAI key answer a chat. */

/** What a made-up provider says about a failure. None of it should be shown. */
export const PROVIDER_WORDS = "Words only the provider wrote.";

const RESPONSE = { id: "resp_e2e", created_at: 1, model: "gpt-e2e", status: "completed" };
const ITEM = { type: "message", id: "item", role: "assistant", content: [] };

/** An answer's first events, up to and including its text. */
const opening = (text: string) => [
  { type: "response.created", response: RESPONSE },
  { type: "response.output_item.added", output_index: 0, item: { ...ITEM, status: "in_progress" } },
  { type: "response.output_text.delta", item_id: "item", output_index: 0, content_index: 0, delta: text },
];

function stream(events: Record<string, unknown>[]): Response {
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

export const streamedAnswer = (text: string) =>
  stream([
    ...opening(text),
    { type: "response.output_item.done", output_index: 0, item: { ...ITEM, status: "completed" } },
    { type: "response.completed", response: { ...RESPONSE, usage: { input_tokens: 1, output_tokens: 1 } } },
  ]);

/** An answer that starts and then fails with this code. */
export const failedAnswer = (code: string) =>
  stream([
    ...opening("The first part of "),
    { type: "response.failed", sequence_number: 3, response: { error: { code, message: PROVIDER_WORDS } } },
  ]);

/** The newest thing the person wrote in a request for an answer. */
export function lastAsked(body: string): string {
  const { input } = JSON.parse(body) as { input: { role?: string; content?: unknown }[] };
  return JSON.stringify(input.findLast(({ role }) => role === "user")?.content ?? "");
}
