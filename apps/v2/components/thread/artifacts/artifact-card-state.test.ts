// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import type { MessagePhase } from "@/lib/messages";
import { deriveHtmlCardState } from "./artifact-card-state";

const page: MessagePhase = { kind: "html", op: "create", mode: "full", htmlId: "page", title: "Plan" };

test("a finished page is loading until its content is here, never being built", () => {
  expect(deriveHtmlCardState(page, undefined, true)).toBe("loading");
  /* The reply that made it can still be writing its text. */
  expect(deriveHtmlCardState(page, undefined, false)).toBe("loading");
});

test("a page is being built while its step is still running", () => {
  const building = { ...page, pending: true };
  expect(deriveHtmlCardState(building, undefined, false)).toBe("working");
  expect(deriveHtmlCardState({ ...building, htmlId: undefined }, undefined, false)).toBe("working");
});

test("a page whose reply ended early is no longer being built", () => {
  expect(deriveHtmlCardState({ ...page, pending: true }, undefined, true)).toBe("loading");
});
