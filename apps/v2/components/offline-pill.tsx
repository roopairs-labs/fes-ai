"use client";

import type { ReactNode } from "react";
import { IconCloudOff } from "@tabler/icons-react";

import { useOfflineHint } from "@/lib/connection-hint";

/* Quiet, not an alarm: changes still work, they just wait for the
   connection (lib/connection-hint.ts). Its own component, so connection
   changes re-render only this. */
export function OfflinePill({ children }: { children: ReactNode }) {
  const offline = useOfflineHint();
  return (
    // A real box, always rendered: Safari drops display:contents elements
    // (and their live region) from the accessibility tree.
    <div role="status" aria-live="polite" className="flex items-center">
      {offline && (
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-[11px] font-medium text-muted-foreground">
          <IconCloudOff size={12} aria-hidden />
          {children}
        </span>
      )}
    </div>
  );
}
