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

/* Text boxes in Settings have no Save button: they save when you leave them.
   Until that works, what was typed lives here and not on the screen, so it
   outlasts a slow save, a failed one and a trip to another section. */

type UnsavedText = {
  text: string;
  status: "typing" | "saving" | "failed";
  /** Left with newer text while a save was running, so save again after it. */
  again: boolean;
  /** Why the last save failed, until the next one starts. */
  problem: string | null;
};

type TextSaver = {
  save: (text: string) => Promise<unknown>;
  /** What to say when saving fails: "Couldn't save your name." */
  problem: string;
  /** Says it better when the failure came with its own words. */
  explain?: (cause: unknown, problem: string) => string;
};

export type SavedText = {
  value: string;
  status: UnsavedText["status"] | "saved";
  problem: string | null;
  type: (text: string) => void;
  leave: () => Promise<void>;
};

/* One entry per box with something unsaved in it, gone once it's saved. */
const boxes = new Map<string, UnsavedText>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function put(id: string, box: UnsavedText | null) {
  if (box) boxes.set(id, box);
  else boxes.delete(id);
  for (const listener of listeners) listener();
}

export const unsavedText = (id: string) => boxes.get(id);

export function typeText(id: string, text: string) {
  const box = boxes.get(id) ?? { status: "typing" as const, problem: null };
  put(id, { ...box, text, again: false });
}

/** Saves what was typed, unless that's what is stored already. Leave `stored`
 *  undefined while nobody knows yet. */
export async function leaveText(
  id: string,
  stored: string | undefined,
  saver: TextSaver,
): Promise<"saved" | "failed" | "nothing"> {
  const box = boxes.get(id);
  if (!box) return "nothing";
  const text = box.text.trim();
  if (box.status === "saving") {
    put(id, { ...box, text, again: true });
    return "nothing";
  }
  if (text === stored) {
    put(id, null);
    return "nothing";
  }
  return save(id, text, saver);
}

async function save(
  id: string,
  text: string,
  saver: TextSaver,
): Promise<"saved" | "failed" | "nothing"> {
  put(id, { text, status: "saving", again: false, problem: null });
  try {
    await saver.save(text);
  } catch (cause) {
    put(id, {
      text: boxes.get(id)?.text ?? text,
      status: "failed",
      again: false,
      problem: saver.explain?.(cause, saver.problem) ?? saver.problem,
    });
    return "failed";
  }
  const box = boxes.get(id);
  if (!box || box.text === text) {
    put(id, null);
    return "saved";
  }
  if (box.again) return save(id, box.text, saver);
  put(id, { ...box, status: "typing" });
  return "nothing";
}

/** A text box that follows what's stored until someone types in it. */
export function useSavedText({
  id,
  stored,
  ...saver
}: TextSaver & {
  /** Names the box and whose it is, so nobody sees another person's text. */
  id: string;
  stored: string | undefined;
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

  const { settingsOpen } = useView();
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = settingsOpen;
    return () => {
      onScreen.current = false;
    };
  }, [settingsOpen]);

  const leave = useCallback(async () => {
    const outcome = await leaveText(
      id,
      latest.current.stored,
      latest.current.saver,
    );
    if (outcome === "saved") setSaved(true);
    if (outcome === "failed" && !onScreen.current)
      showToast(
        `${latest.current.saver.problem} Your text is still in Settings.`,
      );
  }, [id]);

  /* Leaving a box normally moves the cursor out of it. These two don't:
     closing the tab (or switching apps on a phone), and opening another
     section. */
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void leave();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      void leave();
    };
  }, [leave]);

  return {
    value: box?.text ?? stored ?? "",
    status: box?.status ?? (saved ? "saved" : "typing"),
    problem: box?.problem ?? null,
    type: (text: string) => {
      setSaved(false);
      typeText(id, text);
    },
    leave,
  };
}
