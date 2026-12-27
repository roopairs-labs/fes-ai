"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { copyLater } from "@/lib/copy-later";

const COPIED_MS = 1600;

/** Makes a link for an invite and copies it. Browsers can refuse a copy, so
 *  `onBlocked` gets a link that is fine but still has to be copied by hand. */
export function CopyInviteLink({
  getLink,
  onBlocked,
  variant = "ghost",
}: {
  /** Rejects when the server refused, after the caller showed why. */
  getLink: () => Promise<string>;
  onBlocked: (link: string) => void;
  variant?: "ghost" | "outline";
}) {
  const [state, setState] = useState<"idle" | "copying" | "copied">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = setTimeout(() => setState("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    setState("copying");
    const link = getLink();
    try {
      await copyLater(link);
      setState("copied");
    } catch {
      setState("idle");
      await link.then(onBlocked, () => {});
    }
  };

  return (
    <Button type="button" variant={variant} size="sm" disabled={state === "copying"} onClick={() => void copy()}>
      <span aria-live="polite">{state === "copied" ? "Copied" : "Copy link"}</span>
    </Button>
  );
}
