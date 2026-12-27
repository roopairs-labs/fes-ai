"use client";

import { useEffect, useRef, useState } from "react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/integrations-data";
import { formatRelative } from "@/lib/relative-time";
import { showToast } from "@/lib/toasts";
import { SettingsRow } from "../settings-rows";

/* Backfill: walk the chats Whirl hasn't handed to memory yet and upload
   them. Capped to one run a day server-side, so the button spends most of
   its life explaining when the next one unlocks. The run row is a real
   Convex document, so progress ticks in live — no polling. */

const SOFT_REASONS: Record<string, string> = {
  paid: "This needs a paid plan.",
  running: "FES AI is already reading your chats.",
  cooldown: "You can do this once a day.",
  empty: "FES AI has already read all your chats.",
  disabled: 'Turn on "Use memory" first.',
};

export function MemorySyncRow({ onSynced }: { onSynced: () => void }) {
  const { isAuthenticated } = useConvexAuth();
  const status = useQuery(
    api.memoryIndex.getStatus,
    isAuthenticated ? {} : "skip",
  );
  const start = useAction(api.memoryIndex.start);
  const [starting, setStarting] = useState(false);

  const running = status?.isRunning ?? false;
  const wasRunning = useRef(false);

  /* A finished run means new documents upstream — let the list reload. */
  useEffect(() => {
    if (wasRunning.current && !running) onSynced();
    wasRunning.current = running;
  }, [running, onSynced]);

  const lastRun = status?.lastRun ?? null;
  const cooldownEnds = status?.nextAvailableAt ?? null;

  const description = running
    ? lastRun && lastRun.totalThreads > 0
      ? `Reading ${lastRun.processedThreads} of ${lastRun.totalThreads} chats…`
      : "Starting…"
    : lastRun?.status === "failed"
      ? "Last time didn't finish. Try again."
      : cooldownEnds
        ? `Last done ${lastRun?.finishedAt ? formatRelative(lastRun.finishedAt) : "recently"}. You can do this once a day.`
        : "Save memories from the chats FES AI hasn't read yet.";

  const run = async () => {
    if (starting || running) return;
    setStarting(true);
    try {
      const result = await start({});
      if (!result.started) {
        showToast(
          SOFT_REASONS[result.reason ?? ""] ?? "Couldn't start reading your chats.",
        );
      }
    } catch (error) {
      showToast(errorText(error, "Couldn't start reading your chats. Try again."));
    } finally {
      setStarting(false);
    }
  };

  return (
    <SettingsRow
      title="Read past chats"
      description={description}
      control={
        <Button
          variant="secondary"
          size="sm"
          className="min-w-[84px]"
          disabled={starting || running || !!cooldownEnds}
          onClick={() => void run()}
        >
          {starting || running ? <Spinner /> : "Read now"}
        </Button>
      }
    />
  );
}
