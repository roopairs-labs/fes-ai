import { IconAlertTriangleFilled, IconChevronRight } from "@tabler/icons-react";

import { RowPill } from "@/components/row-pill";
import { approverName, formatAgo, formatCents, storeHost } from "./order-model";
import { StatusPill } from "./status-pill";
import type { ListedOrder } from "./use-orders";

/* One request in the team list: what, how much, who asked and where it
   stands. The whole row opens the detail. A checkout whose buyer is gone
   drops the stale buyer line and says who has to check: an owner reads
   that it's them. The detail's fresh read still decides what they can do. */

export function OrderRow({
  order,
  now,
  onOpen,
}: {
  order: ListedOrder;
  now: number;
  onOpen: () => void;
}) {
  /* When it reached its status. A later correction doesn't make an old
     delivery look new. */
  const updated = order.history.findLast((entry) => !entry.corrected)?.at ?? order._creationTime;
  const buyerGone = order.status === "approved" && order.buyerGone;
  const buyer = order.status === "approved" && !buyerGone ? approverName(order.history) : null;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group/row relative flex w-full items-center gap-3 px-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-lg"
      >
        <RowPill />
        <span className="relative flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[14px] font-medium tracking-tight">{order.title}</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-muted-foreground">
            <span>Qty {order.quantity}</span>
            <span aria-hidden>·</span>
            <span>
              {order.totalCents !== undefined
                ? `Paid ${formatCents(order.totalCents)}`
                : `Up to ${formatCents(order.maxCents)}`}
            </span>
            <span aria-hidden>·</span>
            <span className="truncate">{storeHost(order.url)}</span>
            <span aria-hidden className="hidden sm:inline">·</span>
            <span className="hidden truncate sm:inline">{order.requesterName}</span>
          </span>
          {buyerGone && (
            <span className="flex min-w-0 items-center gap-1 text-[12px] font-medium text-amber-700 dark:text-amber-300">
              <IconAlertTriangleFilled size={12} className="shrink-0" />
              <span>
                {order.abandoned
                  ? "Buyer no longer assigned. Check whether the order was placed."
                  : "Nobody is buying this anymore. An owner needs to check it."}
              </span>
            </span>
          )}
          {buyer && (
            <span className="truncate text-[12px] font-medium text-sky-700 dark:text-sky-300">
              {buyer} is buying this
            </span>
          )}
        </span>
        <span className="relative flex shrink-0 flex-col items-end gap-1">
          <StatusPill status={order.status} compact />
          <span className="text-[11.5px] text-muted-foreground">{formatAgo(updated, now)}</span>
        </span>
        <IconChevronRight size={16} className="relative shrink-0 text-muted-foreground/60" />
      </button>
    </li>
  );
}
