// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { seal } from "./locked/crypto";
import {
  ATTACHMENTS_TOO_LONG_ERROR,
  isOverMessageLimit,
  isOverRowLimit,
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  sealedMessageBytes,
} from "./message-limits";
import {
  ATTACHMENTS_TOO_LONG_ERROR as SERVER_ATTACHMENTS_ERROR,
  MAX_MESSAGE_BYTES as SERVER_MAX,
} from "@whirl/backend/convex/turns";

const newKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]) as Promise<CryptoKey>;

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

  test("the sealed size formula matches what seal() really produces", async () => {
    const key = await newKey();
    for (const n of [0, 1, 2, 3, 47, 1000, 4097]) {
      const envelope = await seal(key, "x".repeat(n));
      expect(sealedMessageBytes(n)).toBe(envelope.length);
    }
  });

  test("a locked chat counts the sealed envelope, so it hits the limit near 0.75x", () => {
    const fitsPlain = "a".repeat(800_000);
    expect(isOverMessageLimit(fitsPlain)).toBe(false);
    expect(isOverMessageLimit(fitsPlain, { sealed: true })).toBe(true);
    const fitsSealed = "a".repeat(740_000);
    expect(isOverMessageLimit(fitsSealed, { sealed: true })).toBe(false);
    // The largest locked draft that fits seals to at most the limit.
    let n = Math.floor((MAX_MESSAGE_BYTES * 3) / 4);
    while (sealedMessageBytes(n) > MAX_MESSAGE_BYTES) n -= 1;
    expect(isOverMessageLimit("a".repeat(n), { sealed: true })).toBe(false);
    expect(isOverMessageLimit("a".repeat(n + 1), { sealed: true })).toBe(true);
  });
});

describe("text read from attachments counts toward the same row", () => {
  const file = (chars: number) => ({ id: "a", name: "notes.txt", size: chars, type: "text/plain", storageId: "s", text: "b".repeat(chars) });

  test("same wording as the server", () => {
    expect(ATTACHMENTS_TOO_LONG_ERROR).toBe(SERVER_ATTACHMENTS_ERROR);
  });

  test("body plus attachment text over the limit is refused; each alone fits", () => {
    expect(isOverRowLimit("summarize", [file(600_000)])).toBe(false);
    expect(isOverRowLimit("summarize", [file(600_000), file(600_000)])).toBe(true);
    expect(isOverRowLimit("a".repeat(600_000), [file(600_000)])).toBe(true);
    expect(isOverRowLimit("a".repeat(600_000), [])).toBe(false);
  });
});
