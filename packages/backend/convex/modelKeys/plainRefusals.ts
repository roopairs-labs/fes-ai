import { APICallError, type LanguageModelMiddleware } from "ai";

import type { DirectProvider } from "../inference/directNames";
import { isProviderError, ProviderStreamError, providerStreamError, retryTiming } from "../inference/turnErrors";
import { directRefusal } from "./refusals";
import { keyRefusalWords } from "./refusalWords";

type Middleware = Required<LanguageModelMiddleware>;
type Streamed = Awaited<ReturnType<Middleware["wrapStream"]>>;
type Part = Streamed["stream"] extends ReadableStream<infer P> ? P : never;

/* What OpenAI or Anthropic writes in a failure can repeat the chat, or say
   something about the account. On someone's own key it stops here, before it
   can reach a chat, a log or a job. What goes on is our own words for it, the
   status, and what a retry goes by. */

function inOurWords(message: string, error: unknown): Error {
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
    responseHeaders: retryTiming((name) => responseHeaders[name]),
    isRetryable,
  });
}

function plain(provider: DirectProvider, error: unknown): unknown {
  if (!isProviderError(error)) return error;
  const why = directRefusal(error);
  const said = inOurWords(keyRefusalWords(provider, why ?? "no_answer"), error);
  return why === "out_of_money" ? Object.assign(said, { outOfMoney: true }) : said;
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

/** Whether a reply on someone's own key failed for want of money. The words
 *  above replace the provider's, so it is noted on the error itself. */
export function isOutOfMoney(error: unknown): boolean {
  const { lastError = error } = (error ?? {}) as { lastError?: unknown };
  return (lastError as { outOfMoney?: boolean } | null)?.outOfMoney === true;
}

/** What a failed reply on someone's own key says. Null when the failure isn't
 *  the provider's. */
export function plainRefusalMessage(error: unknown): string | null {
  const { lastError = error } = (error ?? {}) as { lastError?: unknown };
  return APICallError.isInstance(lastError) || lastError instanceof ProviderStreamError
    ? lastError.message
    : null;
}
