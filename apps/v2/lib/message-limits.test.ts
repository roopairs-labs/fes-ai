// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  isOverMessageLimit,
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  pasteMustBeFile,
} from "./message-limits";
import { MAX_MESSAGE_BYTES as SERVER_MAX } from "@whirl/backend/convex/turns";

describe("the composer's message size limit", () => {
  test("is the server's limit and wording", () => {
    expect(MAX_MESSAGE_BYTES).toBe(SERVER_MAX);
    expect(MESSAGE_TOO_LONG_ERROR).toMatch(/too long/i);
  });

  test("counts UTF-8 bytes of the trimmed draft", () => {
    expect(isOverMessageLimit("a".repeat(MAX_MESSAGE_BYTES))).toBe(false);
    expect(isOverMessageLimit(`  ${"a".repeat(MAX_MESSAGE_BYTES)}  `)).toBe(false);
    expect(isOverMessageLimit("a".repeat(MAX_MESSAGE_BYTES + 1))).toBe(true);
    // 4 bytes each.
    expect(isOverMessageLimit("\u{1F9CA}".repeat(MAX_MESSAGE_BYTES / 4 + 1))).toBe(true);
  });

  test("a paste that would push the draft over the limit must become a file", () => {
    const half = "b".repeat(MAX_MESSAGE_BYTES / 2 + 10);
    expect(pasteMustBeFile(half, half, { start: half.length, end: half.length })).toBe(true);
    // Replacing the whole draft with the paste keeps it under.
    expect(pasteMustBeFile(half, half, { start: 0, end: half.length })).toBe(false);
    expect(pasteMustBeFile("", "short paste", { start: 0, end: 0 })).toBe(false);
  });
});
