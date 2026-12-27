"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";

/* Text boxes in Settings have no Save button: they save when you leave them,
   and a long one also when you stop typing for a moment. What was typed lives
   here and not on the screen until it's saved, so it outlasts a slow save, a
   failed one and a trip to another section. */

const PAUSE_MS = 800;

type TypedText = {
  text: string;
  status: "typing" | "saving" | "saved" | "failed";
  /** Why the last save failed, until the next one starts. */
  problem: string | null;
  /** The cursor is out of the box, so what's stored can show again as soon as
   *  this is saved. Until then nothing may change under the cursor. */
  left: boolean;
};

type TextSaver = {
  save: (text: string) => Promise<unknown>;
  /** What to say when saving fails: "Couldn't save your name." */
  problem: string;
  /** Says it better when the failure came with its own words. */
  explain?: (cause: unknown, problem: string) => string;
};

export type SavedText = {
  /** False until it's known what's stored, so nobody types over text they
   *  can't see. */
  ready: boolean;
  value: string;
  status: TypedText["status"] | "untouched";
  problem: string | null;
  /** False when the answer said what's wrong with the text, so sending the
   *  same text again won't help. */
  canRetry: boolean;
  type: (text: string) => void;
  leave: () => Promise<void>;
  /** For `onBlur`. The browser also sends it when you switch to another
   *  window with the cursor still in the box. That saves too, but leaves the
   *  text as it is, for when you come back to it. */
  blur: (event: { target: Element }) => void;
};

/* One entry per box someone typed in, gone once they left it and it's saved. */
const boxes = new Map<string, TypedText>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function put(id: string, box: TypedText | null) {
  if (box) boxes.set(id, box);
  else boxes.delete(id);
  for (const listener of listeners) listener();
}

export const typedText = (id: string) => boxes.get(id);

export function typeText(id: string, text: string) {
  const box = boxes.get(id);
  put(id, {
    text,
    status: !box || box.status === "saved" ? "typing" : box.status,
    problem: box?.problem ?? null,
    left: false,
  });
}

type Outcome = "saved" | "failed" | "nothing";

/** Saves what was typed, unless that's what is stored already. Leave `stored`
 *  undefined while nobody knows yet. */
export async function saveText(
  id: string,
  stored: string | undefined,
  saver: TextSaver,
): Promise<Outcome> {
  const box = boxes.get(id);
  if (!box || box.status === "saving" || box.status === "saved")
    return "nothing";
  const text = box.text.trim();
  if (text !== stored) {
    put(id, { ...box, status: "saving", problem: null });
    try {
      await saver.save(text);
    } catch (cause) {
      put(id, {
        ...(boxes.get(id) ?? box),
        status: "failed",
        problem: saver.explain?.(cause, saver.problem) ?? saver.problem,
      });
      return "failed";
    }
  }
  const now = boxes.get(id) ?? box;
  if (now.text.trim() !== text) {
    put(id, { ...now, status: "typing" });
    return saveText(id, text, saver);
  }
  put(id, now.left ? null : { ...now, status: "saved" });
  return "saved";
}

/** The cursor left the box: drops the spaces around the text and saves it. */
export async function leaveText(
  id: string,
  stored: string | undefined,
  saver: TextSaver,
): Promise<Outcome> {
  const box = boxes.get(id);
  if (!box) return "nothing";
  if (box.status === "saved") {
    put(id, null);
    return "nothing";
  }
  put(id, { ...box, text: box.text.trim(), left: true });
  return saveText(id, stored, saver);
}

/** A text box that follows what's stored until someone types in it. */
export function useSavedText({
  id,
  stored,
  whileTyping = false,
  ...saver
}: TextSaver & {
  /** Names the box and whose it is, so nobody sees another person's text. */
  id: string;
  stored: string | undefined;
  /** Also save after a pause in typing. For text that's long enough to miss. */
  whileTyping?: boolean;
}): SavedText {
  const box = useSyncExternalStore(
    subscribe,
    () => boxes.get(id),
    () => undefined,
  );
  const [saved, setSaved] = useState(false);
  const latest = useRef({ stored, saver });
  useEffect(() => {
    latest.current = { stored, saver };
  });

  const onScreen = useRef(false);
  const run = useCallback(
    async (step: typeof saveText) => {
      const outcome = await step(
        id,
        latest.current.stored,
        latest.current.saver,
      );
      if (outcome === "saved") setSaved(true);
      if (outcome === "failed" && !onScreen.current)
        showToast(
          `${latest.current.saver.problem} Your text is still in Settings.`,
        );
    },
    [id],
  );
  const leave = useCallback(() => run(leaveText), [run]);
  const blur = useCallback(
    ({ target }: { target: Element }) =>
      void run(target === document.activeElement ? saveText : leaveText),
    [run],
  );

  const waiting = whileTyping && box?.status === "typing" ? box.text : null;
  useEffect(() => {
    if (waiting === null) return;
    const timer = setTimeout(() => void run(saveText), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [waiting, run]);

  /* Closing Settings or opening another section doesn't always move the
     cursor out of the box first. A save that already failed is tried once
     more here, because the reason under the box is about to go out of sight. */
  const { settingsOpen } = useView();
  useEffect(() => {
    if (!settingsOpen) return;
    onScreen.current = true;
    return () => {
      onScreen.current = false;
      void leave();
    };
  }, [settingsOpen, leave]);

  /* Nor does switching to another app on a phone. */
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void run(saveText);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [run]);

  return {
    ready: box !== undefined || stored !== undefined,
    value: box?.text ?? stored ?? "",
    status: box?.status ?? (saved ? "saved" : "untouched"),
    problem: box?.problem ?? null,
    canRetry: box?.problem === saver.problem,
    type: (text: string) => typeText(id, text),
    leave,
    blur,
  };
}
