import { createOpenAI, type OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";

import { CHATGPT_API } from "./chatgpt";

type Middleware = Required<LanguageModelMiddleware>;
type Generated = Awaited<ReturnType<Middleware["wrapGenerate"]>>;

/* A chat model on someone's ChatGPT plan. Its address only streams, keeps
   nothing, and takes no limit on the length of an answer. */

const planMiddleware = (options: OpenAILanguageModelResponsesOptions): LanguageModelMiddleware => ({
  specificationVersion: "v4",
  transformParams: async ({ params }) => ({
    ...params,
    maxOutputTokens: undefined,
    providerOptions: { ...params.providerOptions, openai: { ...options } },
  }),
  /* An answer that's wanted in one piece is put together from the stream. */
  wrapGenerate: async ({ doStream }): Promise<Generated> => {
    const { stream, request, response } = await doStream();
    let text = "";
    let finish: Pick<Generated, "finishReason" | "usage" | "providerMetadata"> | undefined;
    let warnings: Generated["warnings"] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value: part } = await reader.read();
      if (done) break;
      if (part.type === "error") throw part.error;
      if (part.type === "stream-start") warnings = part.warnings;
      if (part.type === "text-delta") text += part.delta;
      if (part.type === "finish") finish = part;
    }
    if (!finish) throw new Error("The answer ended early.");
    const { finishReason, usage, providerMetadata } = finish;
    return {
      content: text ? [{ type: "text", text }] : [],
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
}: {
  modelId: string;
  /** Whether this model can think. */
  reasoning: boolean;
  thinking: boolean;
  /** planFetch (request.ts), which puts the person's token on each request. */
  fetch: typeof globalThis.fetch;
}) {
  const openai = createOpenAI({ apiKey: "set-by-planFetch", baseURL: CHATGPT_API, fetch });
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
