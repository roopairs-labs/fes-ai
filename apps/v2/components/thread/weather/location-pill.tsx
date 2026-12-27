"use client";

import { useState } from "react";
import { IconCheck, IconMapPin } from "@tabler/icons-react";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { saveExactLocation } from "@/lib/exact-location";
import { showToast } from "@/lib/toasts";

/** Saves where the person is now, for the next time they ask about the weather
 *  "here". The card it sits on keeps the forecast it has. */
export function LocationPill({ label }: { label: string }) {
  const save = useMutation(api.userContext.reportPreciseLocation);
  const [saved, setSaved] = useState(false);

  if (typeof navigator === "undefined" || !navigator.geolocation) return null;
  if (saved) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[11px]/4 text-muted-foreground">
        <IconCheck size={12} stroke={2.5} />
        Saved for next time
      </span>
    );
  }

  const onClick = async () => {
    const problem = await saveExactLocation(navigator.geolocation, save);
    if (problem) showToast(problem);
    else setSaved(true);
  };

  return (
    <button
      type="button"
      onClick={() => void onClick()}
      className="flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
    >
      <IconMapPin size={12} stroke={2} />
      {label}
    </button>
  );
}
