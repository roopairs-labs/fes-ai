"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { useSavedText } from "@/lib/saved-text";
import { SaveLine } from "./save-status";
import { SettingsRow } from "./settings-rows";

/* Mirrors the backend's MAX_PREFERENCES_LENGTH (convex/preferences.ts). */
const MAX_PREFERENCES_LENGTH = 2000;

/* Free-text "tell the AI about yourself" field. The text is injected into the
   model's system prompt as explicit user preferences. Signed-in only —
   there's no account to pin it to otherwise. */
export function PreferencesField() {
  const { user } = useUser();
  const stored = useQuery(api.preferences.getPreferences, user ? {} : "skip");
  const save = useMutation(api.preferences.setPreferences);
  const box = useSavedText({
    id: `${user?.id}:instructions`,
    stored: stored === undefined ? undefined : (stored?.text ?? ""),
    save: (text) => save({ text }),
    problem: "Couldn't save your instructions.",
    whileTyping: true,
  });

  if (!user) return null;

  return (
    <SettingsRow
      title="Instructions for FES AI"
      description="What it should know about you, and how you like your answers. It follows these in every chat except incognito and locked ones."
    >
      <textarea
        aria-label="Instructions for FES AI"
        value={box.value}
        onChange={(event) =>
          box.type(event.target.value.slice(0, MAX_PREFERENCES_LENGTH))
        }
        onBlur={() => void box.leave()}
        disabled={stored === undefined}
        rows={5}
        maxLength={MAX_PREFERENCES_LENGTH}
        placeholder="For example: I run three restaurants. Keep answers short and tell me who to call."
        className="w-full resize-y rounded-lg bg-well px-3 py-2.5 text-[13px]/5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      />
      <div className="mt-1 flex justify-between gap-4">
        <SaveLine box={box} />
        {box.value.length >= MAX_PREFERENCES_LENGTH - 200 && (
          <p className="shrink-0 text-[11px]/5 tabular-nums text-muted-foreground">
            {box.value.length} / {MAX_PREFERENCES_LENGTH}
          </p>
        )}
      </div>
    </SettingsRow>
  );
}
