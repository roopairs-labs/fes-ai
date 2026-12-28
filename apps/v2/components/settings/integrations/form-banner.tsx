import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";

import { cn } from "@/lib/utils";

const TONES = {
  good: "bg-emerald-500/[0.08] text-emerald-700 dark:bg-emerald-400/[0.1] dark:text-emerald-300",
  warning: "bg-amber-500/[0.08] text-amber-700 dark:bg-amber-400/[0.1] dark:text-amber-300",
  bad: "bg-destructive/[0.08] text-rose-700 dark:text-destructive",
};
const ICONS = { good: IconCheck, warning: IconAlertTriangle, bad: null };

/** A sentence about the form it's in: how a test went, or what changed while it
 *  was open. */
export function FormBanner({
  tone,
  role = tone === "bad" ? "alert" : "status",
  children,
}: {
  tone: keyof typeof TONES;
  role?: "alert" | "status";
  children: React.ReactNode;
}) {
  const Icon = ICONS[tone];
  return (
    <div
      role={role}
      className={cn(
        "flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px]",
        TONES[tone],
      )}
    >
      {Icon && <Icon size={15} stroke={2.25} className="mt-px shrink-0" />}
      {/* Tool names and server errors are both arbitrary strings: they wrap
          inside the banner rather than widening it. */}
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
