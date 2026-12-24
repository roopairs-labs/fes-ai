// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { seal } from "./crypto";
import {
  LOCKED_THREAD_TITLE,
  openTitleOrNull,
  threadDisplayTitle,
  usableOpenedTitle,
} from "./locked-title";

const newKey = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]) as Promise<CryptoKey>;

describe("locked titles: decrypt failure falls back to the placeholder", () => {
  test("a title sealed with this key opens", async () => {
    const key = await newKey();
    const envelope = await seal(key, "Walk-in cooler  readings");
    expect(await openTitleOrNull(key, envelope)).toBe("Walk-in cooler readings");
  });

  test("a wrong key, a damaged envelope or junk gives null, never a throw", async () => {
    const key = await newKey();
    const other = await newKey();
    const envelope = await seal(key, "Quarterly hood cleaning");
    expect(await openTitleOrNull(other, envelope)).toBeNull();
    expect(await openTitleOrNull(key, `${envelope.slice(0, -4)}AAAA`)).toBeNull();
    expect(await openTitleOrNull(key, "wlk1.%%%.***")).toBeNull();
    expect(await openTitleOrNull(key, "not an envelope")).toBeNull();
    expect(await openTitleOrNull(key, null)).toBeNull();
  });

  test("an empty name or one that is still an envelope is not usable", async () => {
    const key = await newKey();
    expect(await openTitleOrNull(key, await seal(key, "   "))).toBeNull();
    expect(usableOpenedTitle("wlk1.aXY.c2VhbGVk")).toBeNull();
    expect(usableOpenedTitle(undefined)).toBeNull();
  });

  test("rows draw the placeholder, never ciphertext or a blank", async () => {
    const key = await newKey();
    const other = await newKey();
    const envelope = await seal(key, "Fryer service");
    const failed = await openTitleOrNull(other, envelope);
    expect(threadDisplayTitle({ locked: true, title: LOCKED_THREAD_TITLE }, failed)).toBe(
      LOCKED_THREAD_TITLE,
    );
    expect(threadDisplayTitle({ locked: true, title: envelope }, null)).toBe(LOCKED_THREAD_TITLE);
    expect(threadDisplayTitle({ locked: true, title: "  " }, null)).toBe(LOCKED_THREAD_TITLE);
    expect(threadDisplayTitle({ locked: true, title: LOCKED_THREAD_TITLE }, "Fryer service")).toBe(
      "Fryer service",
    );
    // Unlocked threads keep their own title untouched.
    expect(threadDisplayTitle({ locked: false, title: "Ice machine" }, "ignored")).toBe("Ice machine");
  });
});
