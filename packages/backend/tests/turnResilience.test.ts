import { expect, test } from "bun:test";

import { createMutationQueue } from "../convex/inference/mutationQueue";
import {
  isTransientConvexError,
  retryTransient,
} from "../convex/inference/transient";
import { APICallError, RetryError } from "ai";
import { ImageEmptyResponseError, ImageGenerationHttpError } from "../convex/inference/image";
import { EmptyModelReplyError } from "../convex/inference/replyRepair";
import {
  BUSY_TURN_MESSAGE,
  errorForLog,
  providerStreamError,
  TURN_FAILED_MESSAGE,
  turnErrorMessage,
} from "../convex/inference/turnErrors";
import {
  TOOL_DEADLINE_MESSAGE,
  withToolDeadline,
} from "../convex/inference/toolDeadline";

const TIMEOUT = new Error(
  "Uncaught Error: Function execution timed out (maximum duration: 1s)",
);

/* Convex's own words when it stops retrying a write that kept colliding, for
   the app's tables and for its own. */
const COLLISIONS = [
  'Documents read from or written to the "freeUsageDaily" table changed while this mutation was being run and on every subsequent retry.',
  "Data read or written in this mutation changed while it was being run. Consider reducing the amount of data read",
];

test("writes that kept colliding are transient", () => {
  for (const words of COLLISIONS) expect(isTransientConvexError(new Error(words))).toBe(true);
});

test("Convex 1s timeouts are transient; real failures are not", () => {
  expect(isTransientConvexError(TIMEOUT)).toBe(true);
  expect(isTransientConvexError(new Error("Assistant message not found"))).toBe(false);
  expect(isTransientConvexError("nope")).toBe(false);
});

test("retryTransient retries a timed-out call and returns its result", async () => {
  let calls = 0;
  const result = await retryTransient(
    async () => {
      calls += 1;
      if (calls < 3) throw TIMEOUT;
      return "ok";
    },
    { sleep: async () => {} },
  );
  expect(result).toBe("ok");
  expect(calls).toBe(3);
});

test("retryTransient gives up after its attempts and never retries real errors", async () => {
  let calls = 0;
  await expect(
    retryTransient(
      async () => {
        calls += 1;
        throw TIMEOUT;
      },
      { attempts: 2, sleep: async () => {} },
    ),
  ).rejects.toBe(TIMEOUT);
  expect(calls).toBe(2);

  let real = 0;
  const failure = new Error("Thread not found");
  await expect(
    retryTransient(
      async () => {
        real += 1;
        throw failure;
      },
      { sleep: async () => {} },
    ),
  ).rejects.toBe(failure);
  expect(real).toBe(1);
});

test("the mutation queue retries a mutation that timed out (it never committed)", async () => {
  let calls = 0;
  const ctx = {
    runMutation: async () => {
      calls += 1;
      if (calls === 1) throw TIMEOUT;
      return "saved";
    },
  };
  const runMutation = createMutationQueue(ctx as never, { sleep: async () => {} });
  await expect<Promise<unknown>>(runMutation({} as never, {} as never)).resolves.toBe("saved");
  expect(calls).toBe(2);
});

test("a busy-server failure reads as a retryable sentence, not a provider error", () => {
  expect(turnErrorMessage(TIMEOUT)).toBe(BUSY_TURN_MESSAGE);
  expect(BUSY_TURN_MESSAGE).not.toMatch(/AI provider error|Function execution/);
  expect(BUSY_TURN_MESSAGE).not.toContain("\u2014");
});

test("only the provider's own failures show their text; anything else is a plain sentence", () => {
  const apiCall = new APICallError({
    message: "Insufficient credits",
    url: "https://openrouter.ai/api/v1/chat/completions",
    requestBodyValues: {},
    statusCode: 402,
  });
  expect(turnErrorMessage(apiCall)).toBe("AI provider error: Insufficient credits");
  expect(
    turnErrorMessage(new RetryError({ message: "Failed after 3 attempts. Last error: Overloaded", reason: "maxRetriesExceeded", errors: [apiCall] })),
  ).toBe("AI provider error: Failed after 3 attempts. Last error: Overloaded");
  // OpenRouter's mid-stream error arrives as plain data.
  expect(turnErrorMessage(providerStreamError({ code: 429, message: "Rate limited upstream" }))).toBe(
    "AI provider error: Rate limited upstream",
  );
  expect(turnErrorMessage(providerStreamError({ code: 500 }))).toBe(
    "AI provider error: The model provider returned an error.",
  );
  expect(turnErrorMessage(new ImageGenerationHttpError(400, "bad prompt"))).toBe(
    "AI provider error: image generation failed (400): bad prompt",
  );
  expect(turnErrorMessage(new ImageEmptyResponseError())).toMatch(/^AI provider error: /);
  expect(turnErrorMessage(new EmptyModelReplyError({ usage: {} as never }))).toMatch(/^AI provider error: Model returned an empty reply/);

  // Our own failures can carry internal ids and function names: never shown.
  const internal = new Error(
    "[Request ID: 3f2a] Server Error\nArgumentValidationError: Value does not match validator. Path: .assistantId Value: \"k17abc123\" in inference:setAssistantStatus",
  );
  const shown = turnErrorMessage(internal);
  expect(shown).toBe(TURN_FAILED_MESSAGE);
  expect(shown).not.toMatch(/k17abc123|inference:|Request ID/);
  expect(turnErrorMessage(new Error("rate limited"))).toBe(TURN_FAILED_MESSAGE);
  expect(turnErrorMessage(new TypeError("Cannot read properties of undefined"))).toBe(TURN_FAILED_MESSAGE);
  expect(turnErrorMessage("x")).toBe(TURN_FAILED_MESSAGE);
  // An Error a provider part carried is judged by its own name, not trusted for coming from the stream.
  expect(turnErrorMessage(providerStreamError(new Error("internal detail")))).toBe(TURN_FAILED_MESSAGE);
  expect(TURN_FAILED_MESSAGE).not.toContain("\u2014");
});

test("a failure is logged with the provider's status, after retries and partway through a reply too", () => {
  const overloaded = new APICallError({ message: "Overloaded", url: "https://openrouter.ai", requestBodyValues: {}, statusCode: 503 });
  const outOfRetries = new RetryError({ message: "Failed after 3 attempts.", reason: "maxRetriesExceeded", errors: [overloaded] });
  const cutOff = providerStreamError({ code: 502, message: "Provider disconnected" });

  const logged = [overloaded, outOfRetries, cutOff].map((error) => errorForLog(error, { isPrivate: true }));
  expect(logged).toEqual([
    { error: "AI_APICallError", statusCode: 503 },
    { error: "AI_RetryError", statusCode: 503 },
    { error: "ProviderStreamError", statusCode: 502 },
  ]);
});

test("an ordinary chat's log entry says why it failed and where, each once", () => {
  const refused = new APICallError({ message: "Only PNG is accepted", url: "https://openrouter.ai", requestBodyValues: {}, statusCode: 400 });
  // Convex keeps the frames alone in an error's stack. Here the stack starts with the words.
  const fromHere = errorForLog(refused, { isPrivate: false });
  expect(fromHere).toEqual({ error: refused.stack!, statusCode: 400 });

  refused.stack = "    at paintImage (../convex/imageWorker.ts:120:14)";
  expect(errorForLog(refused, { isPrivate: false })).toEqual({
    error: "AI_APICallError: Only PNG is accepted\n    at paintImage (../convex/imageWorker.ts:120:14)",
    statusCode: 400,
  });
  expect(errorForLog(refused, { isPrivate: true })).toEqual({ error: "AI_APICallError", statusCode: 400 });
  expect(errorForLog("cut off", { isPrivate: false })).toEqual({ error: "cut off" });
});

test("a tool past its deadline hands the model a partial-answer note instead of hanging", async () => {
  const slow = withToolDeadline(
    { execute: (_input: unknown, _options: unknown) => new Promise<string>(() => {}) },
    { ms: 20 },
  );
  const fast = withToolDeadline({ execute: async (_input: unknown, _options: unknown) => "result" }, { ms: 1000 });
  await expect(slow.execute!({} as never, {} as never)).resolves.toBe(
    TOOL_DEADLINE_MESSAGE,
  );
  await expect(fast.execute!({} as never, {} as never)).resolves.toBe("result");
  expect(TOOL_DEADLINE_MESSAGE).toMatch(/answer with what you have/i);
});

test("a tool without execute passes through untouched", () => {
  const bare: { description: string; execute?: () => void } = { description: "client tool" };
  expect(withToolDeadline(bare, { ms: 10 })).toBe(bare);
});

import { failedTurnPatch } from "../convex/streamWatchdog";
import { TURN_SETUP_FAILED_MESSAGE, setupErrorMessage } from "../convex/inference/turnErrors";

test("a turn that died before its error path settles at once, keeping saved cards", () => {
  const card = { kind: "fes_listings", fes: { tool: "search_companies" } } as never;
  const shimmer = { kind: "thought", pending: true, text: "" } as never;
  const patch = failedTurnPatch(
    { status: "thinking", phases: [card, shimmer] },
    "busy",
    5,
  );
  expect(patch?.status).toBe("error");
  expect(patch?.content).toBe("busy");
  expect(patch?.updatedAt).toBe(5);
  expect(patch && "phases" in patch ? patch.phases : null).toEqual([card]);
});

test("a reply that already has a terminal status is left alone", () => {
  for (const status of ["error", "complete", "stopped"] as const) {
    expect(failedTurnPatch({ status, phases: [] }, "x", 1)).toBeNull();
  }
});

test("setup failures read as busy when transient, plain otherwise", () => {
  expect(setupErrorMessage(TIMEOUT)).toBe(BUSY_TURN_MESSAGE);
  expect(setupErrorMessage(new Error("Thread not found"))).toBe(TURN_SETUP_FAILED_MESSAGE);
});

test("the watchdog's interrupted copy has no em dash", async () => {
  const { INTERRUPTED_TURN_MESSAGE } = await import("../convex/streamWatchdog");
  expect(INTERRUPTED_TURN_MESSAGE).not.toContain("\u2014");
});

import { STALLED_TURN_MESSAGE } from "../convex/inference/turnErrors";

test("a stalled model stream reads as a plain, retryable stop", () => {
  const stall = new DOMException("Chunk timeout of 120000ms exceeded", "TimeoutError");
  expect(turnErrorMessage(stall)).toBe(STALLED_TURN_MESSAGE);
  expect(STALLED_TURN_MESSAGE).not.toContain("\u2014");
});

import { MAX_PROVIDER_ERROR_CHARS } from "../convex/inference/turnErrors";

test("a provider's error text is shown at most MAX_PROVIDER_ERROR_CHARS long, never a whole echoed body", () => {
  const body = `upstream said: ${"<html>internal page ".repeat(200)}`;
  const streamed = turnErrorMessage(providerStreamError({ code: 502, message: body }));
  const thrown = turnErrorMessage(new ImageGenerationHttpError(502, body));
  for (const shown of [streamed, thrown]) {
    expect(shown.startsWith("AI provider error: ")).toBe(true);
    const text = shown.slice("AI provider error: ".length);
    expect(Array.from(text).length).toBeLessThanOrEqual(MAX_PROVIDER_ERROR_CHARS);
    expect(text.endsWith("\u2026")).toBe(true);
  }
  expect(providerStreamError({ message: body }).message.length).toBeLessThanOrEqual(MAX_PROVIDER_ERROR_CHARS);
  // An emoji at the cut is never split into half a character.
  const emoji = providerStreamError("\u{1F9CA}".repeat(MAX_PROVIDER_ERROR_CHARS + 5)).message;
  expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  // Controls: a short message is untouched, a blank one reads as the plain fallback.
  expect(turnErrorMessage(providerStreamError({ message: "Insufficient credits" }))).toBe("AI provider error: Insufficient credits");
  expect(turnErrorMessage(providerStreamError({ message: "   " }))).toBe("AI provider error: The model provider returned an error.");
});

import { InvalidPromptError, UnsupportedFunctionalityError, UnsupportedModelVersionError } from "ai";

test("the SDK refusing what the chosen model can't do shows its own words, clipped", () => {
  expect(turnErrorMessage(new UnsupportedFunctionalityError({ functionality: "tool calls" }))).toBe(
    "AI provider error: 'tool calls' functionality not supported.",
  );
  expect(turnErrorMessage(new InvalidPromptError({ prompt: {}, message: "messages must not be empty" }))).toMatch(
    /^AI provider error: Invalid prompt: messages must not be empty/,
  );
  expect(
    turnErrorMessage(new UnsupportedModelVersionError({ version: "v1", provider: "openrouter", modelId: "m" })),
  ).toMatch(/^AI provider error: Unsupported model version v1/);
  const long = turnErrorMessage(new UnsupportedFunctionalityError({ functionality: "x".repeat(2000) }));
  expect(Array.from(long.slice("AI provider error: ".length)).length).toBeLessThanOrEqual(MAX_PROVIDER_ERROR_CHARS);
});
