import { createOpenAI, type OpenAILanguageModelResponsesOptions } from "@ai-sdk/openai";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";

import { CHATGPT_API } from "./chatgpt";

type Middleware = Required<LanguageModelMiddleware>;
type Generated = Awaited<ReturnType<Middleware["wrapGenerate"]>>;
type Written = Extract<Generated["content"][number], { type: "text" | "reasoning" }>;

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
