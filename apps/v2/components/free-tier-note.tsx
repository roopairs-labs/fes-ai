"use client";

import { IconKeyFilled } from "@tabler/icons-react";

import {
  type ActiveFreeTier,
  freeMessagesLeftLabel,
  freeResetAt,
  modelLabelFromSlug,
  resetTimeLabel,
} from "@/lib/free-tier";
import { useClock } from "@/lib/use-clock";

/* The model picker's free-tier footer: which model every reply runs on,
   what's left, when the count resets, and the way out (your own key). */
export function FreeTierNote({
  freeTier,
  modelName,
  rowClassName,
  onAddKey,
}: {
  freeTier: ActiveFreeTier;
  /** The maker's model name when the catalog knows it, else the slug's. */
  modelName?: string;
  rowClassName: string;
  onAddKey: () => void;
}) {
  const name = modelName ?? modelLabelFromSlug(freeTier.slug);
  const resets = useClock((now) => resetTimeLabel(freeResetAt(now), now));
  return (
    <>
      <div className="px-2 py-1.5 text-xs/4 text-muted-foreground">
        <span className="font-medium text-foreground">Free tier.</span> Every
        reply runs on {name}, a fast model. {freeMessagesLeftLabel(freeTier)}{" "}
        Resets {resets}.
      </div>
      <button type="button" className={rowClassName} onClick={onAddKey}>
        <IconKeyFilled size={15} className="shrink-0 text-muted-foreground" />
        Add your key for every model
      </button>
    </>
  );
}
