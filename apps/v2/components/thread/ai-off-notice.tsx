"use client";

import { IconPlugConnectedX } from "@tabler/icons-react";
import { aiOffSentence } from "@whirl/backend/convex/connectedApps/aiOff";
import { motion } from "motion/react";

import { EASE_OUT } from "@/lib/motion";

/* Under a reply that couldn't use an app because the app's own admins turned AI
   off in it. It has no button: only they can change that. */
export function AiOffNotice({ apps, animate }: { apps: string[]; animate: boolean }) {
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 5 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
      className="mt-2 mb-1 flex w-full max-w-md min-w-0 flex-col gap-2"
    >
      {apps.map((app) => (
        <div
          key={app}
          className="flex min-w-0 items-center gap-3 rounded-2xl bg-well px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]"
        >
          <IconPlugConnectedX size={18} stroke={2} aria-hidden className="shrink-0 text-muted-foreground" />
          <p role="status" className="min-w-0 flex-1 text-[13px]/[18px] [overflow-wrap:anywhere]">
            {aiOffSentence(app)}
          </p>
        </div>
      ))}
    </motion.div>
  );
}
