// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  createStopToVoiceGuard,
  shouldSendOnEnter,
  STOP_TO_VOICE_GRACE_MS,
} from "./composer-keys";

describe("Enter in the composer", () => {
  test("plain Enter sends; Shift+Enter and touch keyboards don't", () => {
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: false }, false)).toBe(true);
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: true }, false)).toBe(false);
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: false }, true)).toBe(false);
    expect(shouldSendOnEnter({ key: "a", shiftKey: false }, false)).toBe(false);
  });

  test("an Enter that commits an IME composition does not send", () => {
    expect(
      shouldSendOnEnter({ key: "Enter", shiftKey: false, isComposing: true }, false),
    ).toBe(false);
    // Safari reports the committing Enter as keyCode 229.
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: false, keyCode: 229 }, false)).toBe(false);
    expect(shouldSendOnEnter({ key: "Enter", shiftKey: false, keyCode: 13 }, false)).toBe(true);
  });
});

describe("Stop giving way to the microphone", () => {
  test("a press right after Stop turns into the mic is ignored, later ones work", () => {
    let clock = 1_000;
    const guard = createStopToVoiceGuard(() => clock);
    guard.observe("voice");
    expect(guard.allowsVoice()).toBe(true);
    guard.observe("stop");
    clock = 5_000;
    guard.observe("voice");
    clock += 100;
    expect(guard.allowsVoice()).toBe(false);
    clock += STOP_TO_VOICE_GRACE_MS;
    expect(guard.allowsVoice()).toBe(true);
  });

  test("faces that never wore Stop don't hold the mic", () => {
    let clock = 1_000;
    const guard = createStopToVoiceGuard(() => clock);
    guard.observe("voice");
    guard.observe("send");
    clock += 10;
    guard.observe("voice");
    expect(guard.allowsVoice()).toBe(true);
  });

  test("re-rendering the same face does not restart the hold", () => {
    let clock = 1_000;
    const guard = createStopToVoiceGuard(() => clock);
    guard.observe("stop");
    guard.observe("voice");
    clock += STOP_TO_VOICE_GRACE_MS;
    guard.observe("voice");
    expect(guard.allowsVoice()).toBe(true);
  });
});
