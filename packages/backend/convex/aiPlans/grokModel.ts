import { createXai, type XaiLanguageModelResponsesOptions } from "@ai-sdk/xai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";

import { openStream, plainly } from "./chatgptModel";
import { GROK_API } from "./grok";

type Middleware = Required<LanguageModelMiddleware>;
type Streamed = Awaited<ReturnType<Middleware["wrapStream"]>>;
type Part = Streamed["stream"] extends ReadableStream<infer P> ? P : never;

/* A chat model on someone's Grok plan. Nothing is kept at the provider, and it
   runs one tool at a time, as every reply here does. */

type Sent = { type?: string; response?: { error?: unknown } };

/** The model client drops why the provider gave up on an answer, so that is
 *  read from what came over the wire and passed on as the stream's error. */
const tellWhyItFailed = () =>
  new TransformStream<Part, Part>({
    transform(part, controller) {
      if (part.type !== "raw") {
        controller.enqueue(part);
        return;
      }
      const { type, response } = (part.rawValue ?? {}) as Sent;
      if (type === "response.failed") controller.enqueue({ type: "error", error: response?.error });
    },
  });

const planMiddleware = (options: XaiLanguageModelResponsesOptions): LanguageModelMiddleware => ({
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({
    ...params,
    includeRawChunks: true,
    providerOptions: { ...params.providerOptions, xai: { ...options } },
  }),
  wrapStream: ({ doStream }) =>
    openStream("grok", async () => {
      const { stream, ...rest } = await doStream();
      return { ...rest, stream: stream.pipeThrough(tellWhyItFailed()) };
    }),
  wrapGenerate: ({ doGenerate }) => plainly("grok", doGenerate),
});

/** The model client has no option for this. */
const oneToolAtATime =
  (send: typeof globalThis.fetch) =>
  (input: RequestInfo | URL, init?: RequestInit) =>
    send(input, {
      ...init,
      body: JSON.stringify({ ...JSON.parse(String(init?.body)), parallel_tool_calls: false }),
    });

/** Grok's newest models always think, and think hard when nothing is said about
 *  it. So with Thinking off this asks for the least there is. */
const effortFor = (thinking: boolean): XaiLanguageModelResponsesOptions =>
  thinking ? { reasoningEffort: "medium", reasoningSummary: "auto" } : { reasoningEffort: "low" };

export function grokModel({
  modelId,
  reasoning,
  thinking,
  fetch,
  baseURL = GROK_API,
}: {
  modelId: string;
  /** Whether this model takes both efforts asked for here. */
  reasoning: boolean;
  thinking: boolean;
  /** planFetch (request.ts), which puts the person's token on each request. */
  fetch: typeof globalThis.fetch;
  baseURL?: string;
}) {
  const xai = createXai({
    apiKey: "set-by-planFetch",
    baseURL,
    fetch: oneToolAtATime(fetch) as typeof globalThis.fetch,
  });
  return wrapLanguageModel({
    model: xai.responses(modelId),
    middleware: planMiddleware({
      store: false,
      ...(reasoning ? effortFor(thinking) : {}),
    }),
  });
}
