// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { ChatMessage } from "../messages";
import { seal } from "./crypto";
import {
  openBodiesStrict,
  removeLockStrict,
  UnlockDecryptError,
} from "./unlock-bodies";

/* A content key straight from WebCrypto: the PBKDF2 stretch isn't what's
   under test here. */
const newKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);

const row = (id: string, content: string, sealed: boolean): ChatMessage =>
  ({ id, role: "user", content, sealed, createdAt: 1, updatedAt: 1 }) as ChatMessage;

describe("removing a lock opens every sealed body strictly", () => {
  test("one malformed sealed body: zero removeLock calls, lock and ciphertext left as they were", async () => {
    const key = await newKey();
    const good = await seal(key, "real message");
    const transcript = [
      row("m1", good, true),
      // Flagged sealed but not a valid envelope (a damaged row).
      row("m2", "wlk1.broken", true),
      row("m3", "Turn interrupted.", false),
    ];
    const before = JSON.stringify(transcript);
    let calls = 0;
    await expect(
      removeLockStrict({
        key,
        readTranscript: async () => transcript,
        readTitle: async () => "Title",
        removeLock: async () => {
          calls += 1;
        },
      }),
    ).rejects.toBeInstanceOf(UnlockDecryptError);
    expect(calls).toBe(0);
    expect(JSON.stringify(transcript)).toBe(before);
  });

  test("a row marked sealed whose text isn't an envelope at all also fails", async () => {
    const key = await newKey();
    await expect(
      openBodiesStrict(key, [row("m1", "looks like plain text", true)]),
    ).rejects.toBeInstanceOf(UnlockDecryptError);
  });

  test("an envelope sealed under another key fails", async () => {
    const key = await newKey();
    const other = await newKey();
    await expect(
      openBodiesStrict(key, [row("m1", await seal(other, "x"), true)]),
    ).rejects.toBeInstanceOf(UnlockDecryptError);
  });

  test("good bodies open, clear rows pass through unchanged, and removeLock runs once", async () => {
    const key = await newKey();
    const transcript = [
      row("m1", await seal(key, "hello"), true),
      row("m2", "Turn interrupted.", false),
    ];
    const sent: unknown[] = [];
    const written = await removeLockStrict({
      key,
      readTranscript: async () => transcript,
      readTitle: async () => "Title",
      removeLock: async (args) => {
        sent.push(args);
      },
    });
    expect(written).toBe(transcript);
    expect(sent).toEqual([
      {
        title: "Title",
        bodies: [
          { messageId: "m1", content: "hello", updatedAt: 1 },
          { messageId: "m2", content: "Turn interrupted.", updatedAt: 1 },
        ],
      },
    ]);
  });
});
