import { createXai, type XaiLanguageModelResponsesOptions } from "@ai-sdk/xai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";

import { GROK_API } from "./grok";

type Middleware = Required<LanguageModelMiddleware>;
type Streamed = Awaited<ReturnType<Middleware["wrapStream"]>>;
type Part = Streamed["stream"] extends ReadableStream<infer P> ? P : never;

/* A chat model on someone's Grok plan. Nothing is kept at the provider, and it
   runs one tool at a time, as every reply here does. */

/** The model client reports a stream that stops early, or one the provider
 *  gave up on, as an answer that finished. This makes it an error. */
const tellCutOff = () =>
  new TransformStream<Part, Part>({
    transform(part, controller) {
      const { finishReason } = part.type === "finish" ? part : {};
      if (part.type !== "finish" || (finishReason!.raw !== undefined && finishReason!.unified !== "error")) {
        controller.enqueue(part);
        return;
      }
      controller.enqueue({ type: "error", error: new Error("The answer ended early.") });
      controller.enqueue({ ...part, finishReason: { ...part.finishReason, unified: "error" } });
    },
  });

const planMiddleware = (options: XaiLanguageModelResponsesOptions): LanguageModelMiddleware => ({
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({
    ...params,
    providerOptions: { ...params.providerOptions, xai: { ...options } },
  }),
  wrapStream: async ({ doStream }) => {
    const { stream, ...rest } = await doStream();
    return { ...rest, stream: stream.pipeThrough(tellCutOff()) };
  },
});

/** The model client has no option for this. */
const oneToolAtATime =
  (send: typeof globalThis.fetch) =>
  (input: RequestInfo | URL, init?: RequestInit) =>
    send(input, {
      ...init,
      body: JSON.stringify({ ...JSON.parse(String(init?.body)), parallel_tool_calls: false }),
    });

export function grokModel({
  modelId,
  reasoning,
  thinking,
  fetch,
}: {
  modelId: string;
  /** Whether this model takes a reasoning effort. */
  reasoning: boolean;
  thinking: boolean;
  /** planFetch (request.ts), which puts the person's token on each request. */
  fetch: typeof globalThis.fetch;
}) {
  const xai = createXai({
    apiKey: "set-by-planFetch",
    baseURL: GROK_API,
    fetch: oneToolAtATime(fetch) as typeof globalThis.fetch,
  });
  return wrapLanguageModel({
    model: xai.responses(modelId),
    middleware: planMiddleware({
      store: false,
      ...(reasoning && thinking ? { reasoningEffort: "medium", reasoningSummary: "auto" } : {}),
    }),
  });
}
