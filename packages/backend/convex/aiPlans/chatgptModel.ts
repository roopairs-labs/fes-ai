import { createOpenAI, type OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { APICallError, wrapLanguageModel, type LanguageModelMiddleware } from "ai";

import { CHATGPT_API } from "./chatgpt";
import { withoutWords } from "./failures";
import type { AiPlanProvider } from "./tables";

type Middleware = Required<LanguageModelMiddleware>;
type Generated = Awaited<ReturnType<Middleware["wrapGenerate"]>>;
type Written = Extract<Generated["content"][number], { type: "text" | "reasoning" }>;

/* A chat model on someone's ChatGPT plan. Its address only streams, keeps
   nothing, and takes no limit on the length of an answer. */

type Streamed = Awaited<ReturnType<Middleware["wrapStream"]>>;
type StreamPart = Streamed["stream"] extends ReadableStream<infer Part> ? Part : never;

/** A call to a model, without the provider's words in what it throws. */
export async function plainly<Answer>(provider: AiPlanProvider, call: () => PromiseLike<Answer>): Promise<Answer> {
  try {
    return await call();
  } catch (error) {
    if (!APICallError.isInstance(error)) throw error;
    const plain = withoutWords(provider, parsed(error.responseBody));
    throw new APICallError({
      message: plain.error.message,
      url: error.url,
      requestBodyValues: error.requestBodyValues,
      statusCode: error.statusCode,
      responseHeaders: error.responseHeaders,
      responseBody: JSON.stringify(plain),
      isRetryable: error.isRetryable,
    });
  }
}

/** The answer's stream. planFetch keeps the provider's words out of a refused
 *  request, and this out of a stream that fails. */
export async function openStream(
  provider: AiPlanProvider,
  doStream: () => PromiseLike<Streamed>,
): Promise<Streamed> {
  const answer = await plainly(provider, doStream);
  const plainErrors = new TransformStream<StreamPart, StreamPart>({
    transform(part, controller) {
      controller.enqueue(
        part.type === "error" ? { ...part, error: withoutWords(provider, part.error) } : part,
      );
    },
  });
  return { ...answer, stream: answer.stream.pipeThrough(plainErrors) };
}

function parsed(body: string | undefined): unknown {
  try {
    return JSON.parse(body ?? "");
  } catch {
    return null;
  }
}

const planMiddleware = (options: OpenAILanguageModelResponsesOptions): LanguageModelMiddleware => ({
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({
    ...params,
    maxOutputTokens: undefined,
    providerOptions: { ...params.providerOptions, openai: { ...options } },
  }),
  wrapStream: ({ doStream }) => openStream("chatgpt", doStream),
  /* An answer that's wanted in one piece is put together from the stream. */
  wrapGenerate: async ({ doStream }): Promise<Generated> => {
    const { stream, request, response } = await openStream("chatgpt", doStream);
    const content: Generated["content"] = [];
    /** Text and thoughts still being written, by their id. */
    const open = new Map<string, Written>();
    let finish: Pick<Generated, "finishReason" | "usage" | "providerMetadata"> | undefined;
    let warnings: Generated["warnings"] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value: part } = await reader.read();
      if (done) break;
      switch (part.type) {
        case "error":
          throw part.error;
        case "stream-start":
          warnings = part.warnings;
          break;
        case "text-start":
        case "reasoning-start": {
          const type = part.type === "text-start" ? "text" : "reasoning";
          const written: Written = { type, text: "", providerMetadata: part.providerMetadata };
          content.push(written);
          open.set(part.id, written);
          break;
        }
        case "text-delta":
        case "reasoning-delta":
        case "text-end":
        case "reasoning-end": {
          const written = open.get(part.id);
          if (!written) break;
          if ("delta" in part) written.text += part.delta;
          /* The last one has all of it. */
          written.providerMetadata = part.providerMetadata ?? written.providerMetadata;
          break;
        }
        case "tool-call":
          content.push(part);
          break;
        case "finish":
          finish = part;
      }
    }
    if (!finish) throw new Error("The answer ended early.");
    const { finishReason, usage, providerMetadata } = finish;
    return {
      content,
      finishReason,
      usage,
      providerMetadata,
      warnings,
      request,
      response,
    };
  },
});

export function chatgptModel({
  modelId,
  reasoning,
  thinking,
  fetch,
  baseURL = CHATGPT_API,
}: {
  modelId: string;
  /** Whether this model can think. */
  reasoning: boolean;
  thinking: boolean;
  /** planFetch (request.ts), which puts the person's token on each request. */
  fetch: typeof globalThis.fetch;
  baseURL?: string;
}) {
  const openai = createOpenAI({ apiKey: "set-by-planFetch", baseURL, fetch });
  return wrapLanguageModel({
    model: openai.responses(modelId),
    middleware: planMiddleware({
      store: false,
      parallelToolCalls: false,
      forceReasoning: reasoning,
      ...(reasoning && thinking ? { reasoningEffort: "medium", reasoningSummary: "auto" } : {}),
    }),
  });
}
