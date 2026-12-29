"use client";

import { IconKeyFilled } from "@tabler/icons-react";

import {
  type ActiveFreeTier,
  freeMessagesLeftLabel,
  modelLabelFromSlug,
} from "@/lib/free-tier";
import { useFreeResetLabel } from "@/lib/use-free-tier";

/* The model picker's free-tier footer: which model every reply runs on,
   what's left, when the count resets, and the way out (your own key). With a
   model on the person's own plan or key picked, it says that one is theirs. */
export function FreeTierNote({
  freeTier,
  modelName,
  keyTrouble,
  own,
  canAddKey = true,
  rowClassName,
  onGoToKey,
}: {
  freeTier: ActiveFreeTier;
  /** The maker's model name when the catalog knows it, else the slug's. */
  modelName?: string;
  /** Why their saved key isn't used, when they have one (useKeyTrouble). */
  keyTrouble?: string | null;
  /** The picked model, when the person's plan or key pays for it. */
  own?: { modelName: string; source: string };
  /** False where their workspace doesn't let them use a key of their own. */
  canAddKey?: boolean;
  rowClassName: string;
  onGoToKey: () => void;
}) {
  const name = modelName ?? modelLabelFromSlug(freeTier.slug);
  const resets = useFreeResetLabel();
  return (
    <>
      <div className="px-2 py-1.5 text-xs/4 text-muted-foreground">
        <span className="font-medium text-foreground">Free tier.</span>{" "}
        {own
          ? `${own.modelName} runs on ${own.source}, so it uses no free messages.`
          : `${keyTrouble ? `${keyTrouble}, so every` : "Every"} reply runs on ${name}, a fast model.`}{" "}
        {freeMessagesLeftLabel(freeTier)} Resets {resets}.
      </div>
      {canAddKey && (
        <button type="button" className={rowClassName} onClick={onGoToKey}>
          <IconKeyFilled size={15} className="shrink-0 text-muted-foreground" />
          {keyTrouble ? "Check your key" : "Add your key"} for every model
        </button>
      )}
    </>
  );
}
