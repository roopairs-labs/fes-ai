import { answerPictures } from "./pictures";

/* OpenRouter's side of a chat: replies a test wrote, streamed the way
   OpenRouter streams them. It also says whether a key works. */

type ToolCall = { tool: string; input: Record<string, unknown> };

export type Step = {
  /** How long the model takes to answer, in milliseconds. */
  wait?: number;
  /** How long it then writes, in milliseconds. Without it, all of the step
   *  comes at once, and the page may only hear of it once it is done. */
  takes?: number;
  cost?: number;
} & (
  /** Text for the person to read. "{tool:count}" in it is what the last tool
   *  gave as its "count", and "{told}" is all of the last message and that
   *  tool's answer, for a model that repeats what it was told. */
  | { text: string }
  /** A tool call. The reply goes on to its next step once the tool answers.
   *  "{told}" works in its input too. */
  | ToolCall
  /** Several tool calls at once. */
  | { calls: ToolCall[] }
  /** OpenRouter refusing the request with this HTTP status. */
  | { status: number; message: string }
);

export type Reply = {
  /** The message this answers, or a part of it no other test sends. */
  to: string;
  /** What the chat is called in the sidebar. */
  title?: string;
  expectedRecordId?: string;
  expectedRecordLabel?: string;
  steps: Step[];
};

const replies = new Map<string, { reply: Reply; streamed: number }>();

/** The models that keep nothing they are sent, so a locked chat may use them. */
const KEEP_NOTHING = ["openai/gpt-5.4-nano", "moonshotai/kimi-k2.6", "x-ai/grok-4.5"];

/** The one model a test can add to the catalog. */
export const CATALOG_MODEL = "openai/gpt-5.4";

const describeModel = () =>
  Response.json({
    data: {
      id: CATALOG_MODEL,
      name: "OpenAI: GPT-5.4",
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      endpoints: [{ context_length: 128_000, supported_parameters: ["tools", "reasoning"] }],
    },
  });

export function setReply(reply: Reply) {
  if (!replies.has(reply.to) && replies.size >= 2_000) {
    const oldest = replies.keys().next().value;
    if (oldest !== undefined) replies.delete(oldest);
  }
  replies.set(reply.to, { reply, streamed: 0 });
}

export function replyCalls(to: string) {
  return replies.get(to)?.streamed ?? 0;
}

type ChatRequest = {
  model: string;
  stream?: boolean;
  messages: { role: string; content: string | { text?: string }[] | null }[];
};

export async function answerModel(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/v1/key") return checkKey(request.headers.get("authorization") ?? "");
  if (pathname === "/api/v1/models") return Response.json({ data: KEEP_NOTHING.map((id) => ({ id })) });
  if (pathname === "/api/v1/images") return answerPictures(request);
  if (pathname === `/api/v1/models/${CATALOG_MODEL}/endpoints`) return describeModel();
  if (pathname !== "/api/v1/chat/completions") return refusal(404, "No stand-in for this.");

  const { model, stream, messages }: ChatRequest = await request.json();
  const asked = messages.findLastIndex(({ role }) => role === "user");
  const question = textOf(messages[asked]?.content);
  const match = [...replies.values()].find(({ reply }) => question.includes(reply.to));
  const reply = match?.reply;

  /* Everything but the reply itself comes in one piece: chat titles, and home
     page suggestions, which fall back to a built-in list. */
  if (!stream) {
    const content = reply?.title ?? "Test chat";
    return Response.json({ id: "gen-e2e", model, choices: [{ message: { role: "assistant", content } }] });
  }

  const answered = messages.slice(asked + 1).filter(({ role }) => role === "assistant").length;
  const systemLines = messages
    .filter(({ role }) => role === "system" || role === "developer")
    .flatMap(({ content }) => textOf(content).split("\n"));
  const records = systemLines
    .filter((line) => line.startsWith('{"integration":') && line.includes('"kind":"job"'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as { id?: string; label?: string }];
      } catch {
        return [];
      }
    });
  const recordMatches = reply?.expectedRecordId === undefined ||
    (records.length === 1 && records[0].id === reply.expectedRecordId);
  const recordLabelMatches = reply?.expectedRecordLabel === undefined ||
    (records[0]?.label === reply.expectedRecordLabel &&
      systemLines.some((line) => line.includes("Use the attached label as the name people see.") &&
        line.includes("If the result identifies the record only by an internal ID, say “the record”.")));
  const step = !recordMatches || !recordLabelMatches
    ? { text: "The fixture did not receive the expected record." }
    : reply?.steps[answered] ?? { text: "No test wrote a reply to this message." };
  if (match) match.streamed++;
  if (step.wait) await new Promise((done) => setTimeout(done, step.wait));
  const lastResult = textOf(messages.findLast(({ role }) => role === "tool")?.content);
  const withTold = (text: string) => text.replace("{told}", () => `${question}\n${lastResult}`);
  if ("text" in step) return play(model, { ...step, text: withTold(withResults(step.text, lastResult)) });
  if (!("tool" in step)) return play(model, step);
  const input = Object.entries(step.input).map(([key, value]) => [key, typeof value === "string" ? withTold(value) : value]);
  return play(model, { ...step, input: Object.fromEntries(input) });
}

const withResults = (text: string, result: string) =>
  text.replace(/\{tool:(\w+)\}/g, (_, name: string) => new RegExp(`"${name}":"?([^",}]+)`).exec(result)?.[1] ?? `no ${name}`);

const checkedKeys = new Set<string>();

/** A made-up key says how it fares: one with "refused" in it is turned down,
 *  one with "outage" gets no real answer, and any other works. One with both
 *  gets no real answer the first time and is turned down after that, so no two
 *  tests can use the same one. */
function checkKey(key: string): Response {
  const first = !checkedKeys.has(key);
  checkedKeys.add(key);
  const refused = key.includes("refused");
  if (key.includes("outage") && (first || !refused)) return refusal(503, "OpenRouter is down.");
  if (refused) return refusal(401, "User not found.");
  return Response.json({ data: { label: "e2e" } });
}

function play(model: string, step: Step): Response {
  if ("status" in step) return refusal(step.status, step.message);
  const deltas =
    "text" in step
      ? step.text.split(/(?<=\s)/).map((content) => ({ content }))
      : ("calls" in step ? step.calls : [step]).flatMap(toolCall).map((call) => ({ tool_calls: [call] }));
  const chunks = [
    ...deltas.map((delta) => ({ choices: [{ delta: { role: "assistant", ...delta } }] })),
    {
      choices: [{ delta: {}, finish_reason: "text" in step ? "stop" : "tool_calls" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: step.cost ?? 0 },
    },
  ];
  const events = chunks.map((chunk) => `data: ${JSON.stringify({ id: "gen-e2e", model, ...chunk })}\n\n`);
  events.push("data: [DONE]\n\n");
  const body = step.takes ? spread(events, step.takes) : events.join("");
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

/** Sends the events one by one, evenly over this many milliseconds. */
function spread(events: string[], takes: number): ReadableStream<Uint8Array> {
  const left = events.map((event) => new TextEncoder().encode(event));
  return new ReadableStream({
    async pull(controller) {
      const event = left.shift();
      if (!event) return controller.close();
      await new Promise((done) => setTimeout(done, takes / events.length));
      controller.enqueue(event);
    },
  });
}

/** The call in one piece, or bit by bit when writing it takes a while. */
function toolCall({ tool, input, takes }: ToolCall & { takes?: number }, index: number) {
  const id = `call_${crypto.randomUUID()}`;
  const [first, ...rest] = JSON.stringify(input).match(takes ? /[^]{1,20}/gu : /[^]+/g)!;
  return [
    { index, id, type: "function", function: { name: tool, arguments: first } },
    ...rest.map((piece) => ({ index, function: { arguments: piece } })),
  ];
}

function textOf(content: ChatRequest["messages"][number]["content"] | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((part) => part.text ?? "").join("\n");
}

function refusal(status: number, message: string): Response {
  return Response.json({ error: { code: status, message } }, { status });
}
