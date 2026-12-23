"use client";

import { useEffect } from "react";
import { IconAlertTriangleFilled } from "@tabler/icons-react";

import { isChunkLoadError, reportClientError } from "./client-errors";

/* The last line before a blank page, for whatever the region boundaries
   didn't catch. Try again re-renders the route in place (queries
   re-subscribe); a missing chunk after a redeploy needs a reload. */
export function RouteError({
  error,
  reset,
  region,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  region: string;
}) {
  useEffect(() => {
    reportClientError(error, { region, ...(error.digest ? { digest: error.digest } : {}) });
  }, [error, region]);

  const retry = () => (isChunkLoadError(error) ? window.location.reload() : reset());

  return (
    <div role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-foreground">
      <div className="flex items-center gap-2 text-muted-foreground">
        <IconAlertTriangleFilled size={18} />
        <span className="text-[15px]/5 font-medium">Something went wrong loading this page.</span>
      </div>
      <p className="max-w-sm text-center text-[13.5px]/5 text-muted-foreground">
        Your chats are saved. Try again, or reload if it keeps happening.
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={retry}
          className="cursor-pointer rounded-full bg-primary px-3.5 py-2 text-[13px]/4 font-medium text-primary-foreground transition-[background-color,scale] duration-150 hover:bg-(--primary-hover) active:scale-[0.96]"
        >
          Try again
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="cursor-pointer rounded-full px-3.5 py-2 text-[13px]/4 font-medium text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
        >
          Reload page
        </button>
      </div>
    </div>
  );
}
