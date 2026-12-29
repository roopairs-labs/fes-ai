import { APICallError, type LanguageModelMiddleware } from "ai";

import type { DirectProvider } from "../inference/directModel";
import { isProviderError, ProviderStreamError, providerStreamError } from "../inference/turnErrors";
import { directRefusalMessage } from "./refusals";
import { KEY_PROVIDERS } from "./providers";

type Middleware = Required<LanguageModelMiddleware>;
type Streamed = Awaited<ReturnType<Middleware["wrapStream"]>>;
type Part = Streamed["stream"] extends ReadableStream<infer P> ? P : never;

/* What OpenAI or Anthropic writes in a failure can repeat the chat, or say
   something about the account. On someone's own key it stops here, before it
   can reach a chat, a log or a job. What goes on is our own words for it, the
   status, and what a retry goes by. */

const RETRY_HEADERS = ["retry-after", "retry-after-ms"];

function plain(provider: DirectProvider, error: unknown): unknown {
  if (!isProviderError(error)) return error;
  const message =
    directRefusalMessage(provider, error) ??
    `${KEY_PROVIDERS[provider].name} couldn't answer this request. Try again, or pick another model.`;
  if (!APICallError.isInstance(error)) {
    return new ProviderStreamError(
      message,
      error instanceof ProviderStreamError ? error.statusCode : undefined,
    );
  }
  const { url, statusCode, responseHeaders = {}, isRetryable } = error;
  return new APICallError({
    message,
    url,
    requestBodyValues: {},
    statusCode,
    responseHeaders: Object.fromEntries(
      Object.entries(responseHeaders).filter(([name]) => RETRY_HEADERS.includes(name.toLowerCase())),
    ),
    isRetryable,
  });
}

/** Keeps the provider's own words out of every way a request can fail. */
export function plainRefusals(provider: DirectProvider): LanguageModelMiddleware {
  const plainly = async <Answer>(call: () => PromiseLike<Answer>): Promise<Answer> => {
    try {
      return await call();
    } catch (error) {
      throw plain(provider, error);
    }
  };
  return {
    specificationVersion: "v4",
    wrapGenerate: ({ doGenerate }) => plainly(doGenerate),
    wrapStream: async ({ doStream }) => {
      const { stream, ...answer } = await plainly(doStream);
      const plainErrors = new TransformStream<Part, Part>({
        transform(part, controller) {
          controller.enqueue(
            part.type === "error"
              ? { ...part, error: plain(provider, providerStreamError(part.error)) }
              : part,
          );
        },
      });
      return { ...answer, stream: stream.pipeThrough(plainErrors) };
    },
  };
}

/** What a failed reply on someone's own key says. Null when the failure isn't
 *  the provider's. */
export function plainRefusalMessage(error: unknown): string | null {
  const { lastError = error } = (error ?? {}) as { lastError?: unknown };
  return APICallError.isInstance(lastError) || lastError instanceof ProviderStreamError
    ? lastError.message
    : null;
}
