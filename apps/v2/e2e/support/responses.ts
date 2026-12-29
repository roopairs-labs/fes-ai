/* An answer as OpenAI's Responses API streams it, which is how a made-up plan
   and a made-up OpenAI key answer a chat. */

export function streamedAnswer(text: string): Response {
  const response = { id: "resp_e2e", created_at: 1, model: "gpt-e2e", status: "completed" };
  const item = { type: "message", id: "item", role: "assistant", content: [] };
  const events = [
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
    { type: "response.output_text.delta", item_id: "item", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { ...item, status: "completed" } },
    { type: "response.completed", response: { ...response, usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

/** The newest thing the person wrote in a request for an answer. */
export function lastAsked(body: string): string {
  const { input } = JSON.parse(body) as { input: { role?: string; content?: unknown }[] };
  return JSON.stringify(input.findLast(({ role }) => role === "user")?.content ?? "");
}
