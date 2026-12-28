import type { ReactNode } from "react";
import {
  IconFeather,
  IconKey,
  IconPaperclip,
  IconSparkles,
  type TablerIcon,
} from "@tabler/icons-react";
import { MAX_UPLOAD_BYTES } from "@whirl/backend/convex/uploads/limits";

import { freeDailyLabel } from "@/lib/free-tier";
import type { PublicOffer } from "@/lib/public-offer";
import { cn } from "@/lib/utils";
import { PlanMark } from "./plan-mark";

/* The two pricing pages don't share a palette: /pricing wears the app's
   tokens, /about/pricing the marketing shell's literal whites. */
const TONES = {
  app: {
    card: "rounded-2xl bg-surface ring-border",
    icon: "bg-muted",
    muted: "text-muted-foreground",
  },
  marketing: {
    card: "rounded-3xl bg-white ring-black/7 dark:bg-[#161615] dark:ring-white/8",
    icon: "bg-black/5 dark:bg-white/8",
    muted: "text-neutral-600 dark:text-neutral-400",
  },
} as const;

function freeFacts(perDay: PublicOffer["freeMessagesPerDay"]) {
  const facts: { icon: TablerIcon; label: string }[] =
    perDay === null
      ? [{ icon: IconKey, label: "Any model, on your own OpenRouter key" }]
      : [
          {
            icon: IconSparkles,
            label: perDay
              ? `${freeDailyLabel(perDay)} for each person, shared by your team`
              : "Free messages every day",
          },
          { icon: IconFeather, label: "A fast AI model for every reply" },
        ];
  return [
    ...facts,
    {
      icon: IconPaperclip,
      label: `Photos and PDFs up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB each`,
    },
  ];
}

/** Everything FES AI offers while it sells no plans, on both pricing pages. */
export function FreeOffer({
  offer,
  action,
  keyTrouble,
  tone = "app",
  className,
}: {
  offer: PublicOffer;
  action: ReactNode;
  /** Why the reader's saved key isn't used, when they have one. */
  keyTrouble?: string | null;
  tone?: keyof typeof TONES;
  className?: string;
}) {
  const styles = TONES[tone];
  const { freeMessagesPerDay } = offer;
  return (
    <div className={className}>
      <article
        className={cn(
          "grid gap-6 p-5 ring-1 sm:grid-cols-2 sm:gap-10 sm:p-6",
          styles.card,
        )}
      >
        <div className="flex flex-col items-start">
          <PlanMark plan="free" />
          <h2 className="mt-4 text-base font-semibold">Free</h2>
          <p className="mt-1 text-[32px] font-semibold tracking-tight">$0</p>
          <div className="mt-4">{action}</div>
        </div>
        <ul className="flex flex-col gap-2.5 sm:justify-center">
          {freeFacts(freeMessagesPerDay).map(({ icon: Icon, label }) => (
            <li key={label} className="flex items-start gap-2.5 text-[13px]/5">
              <span
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-md",
                  styles.icon,
                )}
              >
                <Icon size={12} stroke={2} />
              </span>
              {label}
            </li>
          ))}
        </ul>
      </article>
      {freeMessagesPerDay !== null && (
        <p className={cn("mt-4 text-[13px]/5", styles.muted)}>
          Want another model or more messages?{" "}
          {keyTrouble
            ? `${keyTrouble}. Check your key in Settings > Models.`
            : "Add your own OpenRouter key in Settings and pay OpenRouter directly."}
        </p>
      )}
    </div>
  );
}
