// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import { modelKeyErrorMessage } from "./model-key";

test("a failure over the OpenRouter key keeps the server's words", () => {
  const error = new ConvexError({ code: "MODEL_KEY", message: "OpenRouter turned down your saved key." });
  expect(modelKeyErrorMessage(error)).toBe("OpenRouter turned down your saved key.");
});

test("the daily limit without a key adds when it resets", () => {
  const message = "You've reached the limit for voice input.";
  const error = new ConvexError({ code: "MODEL_KEY", message, resetsAt: Date.UTC(2026, 11, 28) });
  expect(modelKeyErrorMessage(error)).toStartWith(`${message} The limit resets `);
});

test.each([
  new ConvexError("We didn't catch that. Try again?"),
  new ConvexError({ code: "UPLOAD_NOT_AVAILABLE", message: "Attach the file again." }),
  new Error("Upload failed with 500"),
  null,
])("any other failure is not about the key (%#)", (error: unknown) => {
  expect(modelKeyErrorMessage(error)).toBeNull();
});
