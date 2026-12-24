/* Small, pure rules for the composer's keyboard and action button, kept out
   of the component so they can be tested without a DOM. */

/** The parts of a keydown the Enter rule reads. */
export type EnterKeyEvent = {
  key: string;
  shiftKey: boolean;
  /** KeyboardEvent.isComposing: an IME (Japanese, Korean, Chinese and
   *  others) is mid-composition and this Enter commits the candidate. */
  isComposing?: boolean;
  /** 229 is what browsers report for keys an IME handles (Safari sends it
   *  for the committing Enter instead of isComposing). */
  keyCode?: number;
};

/**
 * Whether this keydown should send the draft. Shift+Enter is a newline,
 * touch keyboards keep Enter as a newline, and an Enter that commits an IME
 * composition belongs to the IME, not to send: treating it as send would
 * post a half-typed message.
 */
export function shouldSendOnEnter(
  event: EnterKeyEvent,
  coarsePointer: boolean,
): boolean {
  if (event.key !== "Enter" || event.shiftKey || coarsePointer) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  return true;
}

/** How long the action button ignores a voice press after Stop gave way. */
export const STOP_TO_VOICE_GRACE_MS = 600;

/**
 * The action button wears Stop while a reply runs and the microphone once
 * it ends, in the same spot. A click aimed at Stop that lands just after the
 * reply finished would start voice input (and the browser's microphone
 * prompt). This remembers when Stop last gave way and holds voice presses
 * for a short grace period after it.
 */
export function createStopToVoiceGuard(now: () => number = () => Date.now()) {
  let previous: string | null = null;
  let stopEndedAt = Number.NEGATIVE_INFINITY;
  return {
    /** Call with every face the button takes, in order. */
    observe(state: string) {
      if (previous === "stop" && state !== "stop") stopEndedAt = now();
      previous = state;
    },
    /** False during the grace period right after Stop gave way. */
    allowsVoice(): boolean {
      return now() - stopEndedAt >= STOP_TO_VOICE_GRACE_MS;
    },
  };
}
