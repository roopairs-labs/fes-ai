import { APICallError, RetryError } from "ai";

import { isTransientConvexError } from "./transient";

/* What the user reads when a turn fails. A busy deployment is not the
   model's fault and "Function execution timed out" means nothing to an
   operator, so that case gets a plain sentence that keeps the cards above
   it in play. A real provider failure (the model API refused or broke)
   keeps its own message, which tells a user with their own key what to fix
   ("insufficient credits"). Anything else (a Convex call, a validator, our
   own code) gets TURN_FAILED_MESSAGE: its text can carry internal ids and
   function names, so it goes to the server log only. */
export const BUSY_TURN_MESSAGE =
  "I couldn't finish this reply because the server was busy for a moment. Anything I already found is still above. Try again and I'll pick it back up.";

/** The model or a tool went silent past the stall bound. */
export const STALLED_TURN_MESSAGE =
  "The model stopped responding, so I ended this reply instead of leaving you waiting. Anything I already found is still above. Try again.";

/** Any failure that isn't the provider's own. */
export const TURN_FAILED_MESSAGE = "FES AI hit a problem answering. Try again.";

/** An error part the provider streamed as plain data (OpenRouter sends
 *  `{ code, message }` mid-stream), not an Error of its own. */
export class ProviderStreamError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    /** The provider's own name for what went wrong. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ProviderStreamError";
  }
}

/** The model quit partway through its answer: it went silent, its connection
 *  closed, or the provider gave up on it without saying why. */
export class ReplyCutShortError extends Error {
  constructor() {
    super("The model quit partway through its reply.");
    this.name = "ReplyCutShortError";
  }
}

/** Whether a step ended without the model saying it was done. OpenRouter gives
 *  every finished answer a reason of its own. */
export function endedCutShort(step: { finishReason: string; rawFinishReason?: string }): boolean {
  return step.finishReason === "other" && (step.rawFinishReason ?? "error") === "error";
}

/** What an `error` stream part throws: an Error as it came (judged by its
 *  name below), the provider's own data as a ProviderStreamError. */
export function providerStreamError(raw: unknown): Error {
  if (raw instanceof Error) return raw;
  const { message, code, type } = streamedErrorData(raw);
  const name = code ?? type;
  return new ProviderStreamError(
    clipProviderText(typeof message === "string" ? message : "") || PROVIDER_ERROR_FALLBACK,
    typeof code === "number" ? code : undefined,
    typeof name === "string" ? name : undefined,
  );
}

type StreamedErrorData = {
  message?: unknown;
  code?: unknown;
  type?: unknown;
  details?: { error_code?: unknown } | null;
};

/** OpenAI wraps its own as `{ error }` or, for a reply that failed partway,
 *  `{ response: { error } }`. */
function streamedErrorData(raw: unknown): StreamedErrorData {
  if (typeof raw === "string") return { message: raw };
  const data = (raw ?? {}) as StreamedErrorData & {
    error?: StreamedErrorData | null;
    response?: { error?: StreamedErrorData | null } | null;
  };
  return data.error ?? data.response?.error ?? data;
}

/** What a provider called the problem, however it came: a refused request, a
 *  stream that opened with an error, or one that failed partway. Null when it
 *  isn't the provider's. Its words are only for telling problems apart. */
export function readProviderRefusal(
  error: unknown,
): { status?: number; codes: string[]; message: string } | null {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  if (last instanceof ProviderStreamError) {
    return { status: last.statusCode, codes: last.code ? [last.code] : [], message: last.message };
  }
  if (!APICallError.isInstance(last)) return null;
  const { code, type, details } = streamedErrorData(parsedOrNull(last.responseBody));
  return {
    status: last.statusCode,
    codes: [code, type, details?.error_code].filter((name) => typeof name === "string"),
    message: last.message,
  };
}

function parsedOrNull(body: string | undefined): unknown {
  try {
    return JSON.parse(body ?? "");
  } catch {
    return null;
  }
}

/** How long a provider said to wait, from a failed response's headers. Only
 *  numbers: anything else there is the provider's own words. */
export function retryTiming(header: (name: string) => string | null | undefined): Record<string, string> {
  const timing: Record<string, string> = {};
  for (const name of ["retry-after", "retry-after-ms"]) {
    const value = header(name);
    if (value && /^\d{1,9}(\.\d{1,3})?$/.test(value)) timing[name] = value;
  }
  return timing;
}

const PROVIDER_ERROR_FALLBACK = "The model provider returned an error.";

/** The most of a provider's own error text a user is shown. It is the
 *  provider's words, kept so "insufficient credits" reads as such, but
 *  never a whole echoed body. */
export const MAX_PROVIDER_ERROR_CHARS = 500;

/** Trimmed and cut to MAX_PROVIDER_ERROR_CHARS characters (whole code
 *  points, so an emoji is never split), with an ellipsis when cut. */
export function clipProviderText(text: string): string {
  const chars = Array.from(text.trim());
  if (chars.length <= MAX_PROVIDER_ERROR_CHARS) return chars.join("");
  return `${chars.slice(0, MAX_PROVIDER_ERROR_CHARS - 1).join("").trimEnd()}\u2026`;
}

/* The provider's own failures, by name: the AI SDK's call, retry and
   response errors (the provider answered with an error, nothing, or
   something unreadable), an empty model reply after repair, an error the
   provider streamed, and the Images API's HTTP failure. Also the SDK's
   refusals of what we asked the chosen model for (a feature, prompt shape
   or model version it doesn't take): the user picked that model, so its
   words ("tool calls are not supported") say what to change. */
const PROVIDER_ERROR_NAMES: ReadonlySet<string> = new Set([
  "AI_APICallError",
  "AI_RetryError",
  "AI_EmptyResponseBodyError",
  "AI_InvalidResponseDataError",
  "AI_JSONParseError",
  "AI_TypeValidationError",
  "AI_NoContentGeneratedError",
  "AI_NoOutputGeneratedError",
  "AI_NoSuchModelError",
  "AI_UnsupportedFunctionalityError",
  "AI_InvalidPromptError",
  "AI_UnsupportedModelVersionError",
  "EmptyModelReplyError",
  "ProviderStreamError",
  "ImageGenerationHttpError",
]);

export function isProviderError(error: unknown): error is Error {
  return error instanceof Error && PROVIDER_ERROR_NAMES.has(error.name);
}

function isStallTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "TimeoutError" &&
    /^(Chunk|Step|Total) timeout/.test(error.message)
  );
}

/** Why something failed and where. On Convex an error's stack has only the where. */
function wordsAndFrames(error: unknown): string {
  const words = String(error);
  const stack = (error instanceof Error && error.stack) || "";
  return stack.includes(words) ? stack : `${words}\n${stack}`.trim();
}

/** A failure as the server log keeps it: why, where it came from and the
 *  provider's status, never the request. The words of an error can quote the
 *  chat (a provider repeating the message it refused, a tool its input), so an
 *  incognito or locked chat's entry has only the error's name and the status. */
export function errorForLog(error: unknown, { isPrivate }: { isPrivate: boolean }) {
  const { name, lastError } = (error ?? {}) as { name?: string; lastError?: unknown };
  // When retries run out, the provider's answer is on the last one's error.
  const { status, statusCode = status } = (lastError ?? error ?? {}) as {
    status?: number;
    statusCode?: number;
  };
  return {
    error: isPrivate ? (name ?? typeof error) : wordsAndFrames(error),
    ...(statusCode !== undefined ? { statusCode } : {}),
  };
}

/** What a failed turn throws once its reply says what went wrong, so its job
 *  still counts as failed. Convex logs that error's words and keeps them on the
 *  job for days, so a private chat's has only what the log has. */
export function turnFailure(error: unknown, { isPrivate }: { isPrivate: boolean }): unknown {
  if (!isPrivate) return error;
  const { error: name, statusCode } = errorForLog(error, { isPrivate });
  return new Error(statusCode === undefined ? name : `${name} (${statusCode})`);
}

export function turnErrorMessage(error: unknown, { isPrivate } = { isPrivate: false }): string {
  if (isTransientConvexError(error)) return BUSY_TURN_MESSAGE;
  if (isStallTimeout(error) || error instanceof ReplyCutShortError) return STALLED_TURN_MESSAGE;
  // The reason goes to the log; the user reads the provider's own words, or a
  // plain sentence when the failure isn't the provider's.
  console.error("assistant_turn_failed", errorForLog(error, { isPrivate }));
  if (isProviderError(error)) {
    return `AI provider error: ${clipProviderText(error.message) || PROVIDER_ERROR_FALLBACK}`;
  }
  return TURN_FAILED_MESSAGE;
}

/** A turn that failed before the model ever started. */
export const TURN_SETUP_FAILED_MESSAGE =
  "Something went wrong before I could start this reply. Try again.";

export function setupErrorMessage(error: unknown): string {
  return isTransientConvexError(error) ? BUSY_TURN_MESSAGE : TURN_SETUP_FAILED_MESSAGE;
}
