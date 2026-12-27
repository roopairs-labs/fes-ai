/* OpenRouter's side of a chat: replies a test wrote, streamed the way
   OpenRouter streams them. */

export type Step =
  /** Text for the person to read. */
  | { text: string }
  /** A tool call. The reply goes on to its next step once the tool answers. */
  | { tool: string; input: Record<string, unknown> }
  /** OpenRouter refusing the request with this HTTP status. */
  | { status: number; message: string };

export type Reply = {
  /** The message this answers, or a part of it no other test sends. */
  to: string;
  /** What the chat is called in the sidebar. */
  title?: string;
  steps: Step[];
};

const replies = new Map<string, Reply>();

export function setReply(reply: Reply) {
  replies.set(reply.to, reply);
}

type ChatRequest = {
  model: string;
  stream?: boolean;
  messages: { role: string; content: string | { text?: string }[] | null }[];
};

export async function answerModel(request: Request): Promise<Response> {
  if (new URL(request.url).pathname !== "/api/v1/chat/completions") return refusal(404, "No stand-in for this.");

  const { model, stream, messages }: ChatRequest = await request.json();
  const asked = messages.findLastIndex(({ role }) => role === "user");
  const question = textOf(messages[asked]?.content);
  const reply = [...replies.values()].find(({ to }) => question.includes(to));

  /* Everything but the reply itself comes in one piece: chat titles, and home
     page suggestions, which fall back to a built-in list. */
  if (!stream) {
    const content = reply?.title ?? "Test chat";
    return Response.json({ id: "gen-e2e", model, choices: [{ message: { role: "assistant", content } }] });
  }

  const step = messages.slice(asked + 1).filter(({ role }) => role === "assistant").length;
  return play(model, reply?.steps[step] ?? { text: "No test wrote a reply to this message." });
}

function play(model: string, step: Step): Response {
  if ("status" in step) return refusal(step.status, step.message);
  const deltas =
    "text" in step
      ? step.text.split(/(?<=\s)/).map((content) => ({ content }))
      : [{ tool_calls: [toolCall(step)] }];
  const chunks = [
    ...deltas.map((delta) => ({ choices: [{ delta: { role: "assistant", ...delta } }] })),
    {
      choices: [{ delta: {}, finish_reason: "text" in step ? "stop" : "tool_calls" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 },
    },
  ];
  const events = chunks.map((chunk) => `data: ${JSON.stringify({ id: "gen-e2e", model, ...chunk })}\n\n`);
  return new Response(`${events.join("")}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function toolCall({ tool, input }: { tool: string; input: Record<string, unknown> }) {
  const id = `call_${crypto.randomUUID()}`;
  return { index: 0, id, type: "function", function: { name: tool, arguments: JSON.stringify(input) } };
}

function textOf(content: ChatRequest["messages"][number]["content"] | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((part) => part.text ?? "").join("\n");
}

function refusal(status: number, message: string): Response {
  return Response.json({ error: { code: status, message } }, { status });
}
