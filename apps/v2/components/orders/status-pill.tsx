import {
  IconBan,
  IconCircleCheckFilled,
  IconCircleXFilled,
  IconClockFilled,
  IconPackage,
  IconPackageOff,
  IconPencil,
  IconReceiptFilled,
  IconReceiptRefund,
  IconTruckDelivery,
  type Icon,
} from "@tabler/icons-react";

import { cn } from "@/lib/utils";
import type { OrderStatus } from "./order-model";

/* One look per status, shared by the list, the detail and the history. */

type Tone = "waiting" | "go" | "done" | "stopped" | "quiet";

export const STATUS_META: Record<
  OrderStatus,
  { label: string; short: string; icon: Icon; tone: Tone }
> = {
  requested: { label: "Waiting for approval", short: "Waiting", icon: IconClockFilled, tone: "waiting" },
  approved: { label: "Approved, ready to buy", short: "Approved", icon: IconCircleCheckFilled, tone: "go" },
  declined: { label: "Declined", short: "Declined", icon: IconCircleXFilled, tone: "stopped" },
  cancelled: { label: "Cancelled", short: "Cancelled", icon: IconBan, tone: "quiet" },
  ordered: { label: "Ordered", short: "Ordered", icon: IconReceiptFilled, tone: "go" },
  shipped: { label: "Shipped", short: "Shipped", icon: IconTruckDelivery, tone: "go" },
  delivered: { label: "Delivered", short: "Delivered", icon: IconPackage, tone: "done" },
  lost: { label: "Lost on the way", short: "Lost", icon: IconPackageOff, tone: "stopped" },
  refunded: { label: "Refunded", short: "Refunded", icon: IconReceiptRefund, tone: "quiet" },
};

const TONE_CLASSES: Record<Tone, string> = {
  waiting: "bg-amber-500/10 text-amber-700 dark:bg-amber-300/10 dark:text-amber-300",
  go: "bg-sky-500/10 text-sky-700 dark:bg-sky-400/10 dark:text-sky-300",
  done: "bg-fes-green-tint text-fes-green-text dark:bg-emerald-400/10 dark:text-emerald-300",
  stopped: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  quiet: "bg-muted text-muted-foreground",
};

export function StatusPill({
  status,
  compact = false,
  className,
}: {
  status: OrderStatus;
  compact?: boolean;
  className?: string;
}) {
  const meta = STATUS_META[status];
  const StatusIcon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px]/4 font-medium whitespace-nowrap",
        TONE_CLASSES[meta.tone],
        className,
      )}
    >
      <StatusIcon size={12} />
      {compact ? meta.short : meta.label}
    </span>
  );
}

/** A step in the history: the status it moved to, or a pencil for a fix. */
export function StepDot({ status, corrected = false }: { status: OrderStatus; corrected?: boolean }) {
  const { icon: StepIcon, tone } = corrected
    ? { icon: IconPencil, tone: "quiet" as const }
    : STATUS_META[status];
  return (
    <span
      className={cn(
        "relative flex size-6 shrink-0 items-center justify-center rounded-full",
        TONE_CLASSES[tone],
      )}
    >
      <StepIcon size={13} />
    </span>
  );
}
