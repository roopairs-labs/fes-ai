import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { tracedStreamText, untracedStreamText } from "../braintrust";

/* Convex ends an action over any rejected promise nobody handles. A model call
   that fails before its first word must not leave one behind, or the turn dies
   with its error unsaved and the reply hangs until the watchdog finds it.
   The AI SDK cleans up after itself only on Node, which vitest is and Convex
   isn't, so these tests hide Node from it. */

const release = Object.getOwnPropertyDescriptor(process, "release")!;
const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown) => void unhandled.push(reason);

beforeEach(() => {
  unhandled.length = 0;
  Object.defineProperty(process, "release", { ...release, value: undefined });
  process.on("unhandledRejection", recordUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", recordUnhandled);
  Object.defineProperty(process, "release", release);
});

const refusingModel = (status: number, message: string) =>
  createOpenRouter({
    apiKey: "sk-or-" + "test",
    fetch: async () => Response.json({ error: { code: status, message } }, { status }),
  }).chat("test/model");

describe.each([
  { name: "tracedStreamText", stream: tracedStreamText },
  { name: "untracedStreamText", stream: untracedStreamText },
])("$name", ({ stream }) => {
  test.each([
    ["a refused key", 401, "User not found."],
    ["no credits", 402, "This request requires more credits."],
    ["an outage", 503, "No provider is available."],
  ])("%s reaches the turn as an error and leaves no rejected promise behind", async (_, status, message) => {
    const result = stream({
      model: refusingModel(status, message),
      prompt: "why is the walk-in warm",
      maxRetries: 0,
      onError: () => {},
    });

    const errors: unknown[] = [];
    for await (const part of result.fullStream) {
      if (part.type === "error") errors.push(part.error);
    }
    // Node reports an unhandled rejection only after the microtasks have run.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(errors).toMatchObject([{ statusCode: status, message }]);
    expect(unhandled).toEqual([]);
  });
});
