import { IconExternalLink } from "@tabler/icons-react";

import { CorrectPanel, type SendCorrection } from "./correct-panel";
import { describeCorrection } from "./correction";
import { OrderActions, type SendEvent } from "./order-actions";
import { stepName } from "./outcome";
import { OutcomePanel, type SendOutcome } from "./outcome-panel";
import { ReconcilePanel, type SendReconcile } from "./reconcile-panel";
import {
  approverName,
  formatCents,
  formatWhen,
  storeHost,
  trackingUrl,
  type BusyAction,
  type OrderRecovery,
  type Viewer,
} from "./order-model";
import { StatusPill, StepDot } from "./status-pill";
import type { PurchaseOrder } from "./use-orders";

/* Everything about one request: the facts, the next step for this viewer,
   and the full history of who moved it and when. */

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[11.5px] font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-[13px]/5 break-words">{children}</dd>
    </div>
  );
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full items-center gap-1 text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
    >
      <span className="truncate">{children}</span>
      <IconExternalLink size={13} className="shrink-0 text-muted-foreground" />
    </a>
  );
}

/* An abandoned checkout shows no way to the store and no buyer: the
   approver who claimed it can no longer buy it. */
export function OrderFacts({ order, buyerGone = false }: { order: PurchaseOrder; buyerGone?: boolean }) {
  const tracking =
    order.carrier && order.trackingNumber ? trackingUrl(order.carrier, order.trackingNumber) : null;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
      <Fact label="Store">
        {buyerGone ? storeHost(order.url) : <ExternalLink href={order.url}>{storeHost(order.url)}</ExternalLink>}
      </Fact>
      <Fact label="Quantity">{order.quantity}</Fact>
      <Fact label="Spend up to">{formatCents(order.maxCents)}</Fact>
      {order.totalCents !== undefined && <Fact label="Total paid">{formatCents(order.totalCents)}</Fact>}
      <Fact label="Requested by">{order.requesterName}</Fact>
      {order.status === "approved" && !buyerGone && (
        <Fact label="Buyer">{approverName(order.history) ?? "The approver"}</Fact>
      )}
      {order.po && <Fact label="PO number">{order.po}</Fact>}
      {order.orderNumber && (
        <Fact label="Store order number">
          <span className="font-mono text-[12.5px]">{order.orderNumber}</span>
        </Fact>
      )}
      {order.carrier && order.trackingNumber && (
        <Fact label={`Tracking (${order.carrier})`}>
          {tracking ? (
            <ExternalLink href={tracking}>{order.trackingNumber}</ExternalLink>
          ) : (
            <span className="font-mono text-[12.5px]">{order.trackingNumber}</span>
          )}
        </Fact>
      )}
      <div className="col-span-2">
        <Fact label="Ship to">
          <span className="whitespace-pre-line">{order.shipTo}</span>
        </Fact>
      </div>
    </dl>
  );
}

export function OrderHistory({ history }: { history: PurchaseOrder["history"] }) {
  return (
    <ol className="flex flex-col">
      {history.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className="relative flex gap-3 pb-3 last:pb-0">
          {index < history.length - 1 && (
            <span aria-hidden className="absolute top-6 bottom-0 left-3 w-px bg-border" />
          )}
          <StepDot status={entry.status} corrected={!!entry.corrected} />
          <div className="min-w-0 pt-0.5">
            <p className="text-[13px]/5">
              <span className="font-medium">{stepName(history, index)}</span>
              <span className="text-muted-foreground"> by {entry.by}</span>
              {entry.reconciled && (
                <span className="ml-1.5 rounded-full bg-muted px-1.5 py-px text-[11px] font-medium text-muted-foreground">
                  Reconciled
                </span>
              )}
            </p>
            {entry.corrected && describeCorrection(entry.corrected).map(({ field, label, from, to }) => (
              <p key={field} className="text-[12.5px]/5 break-words text-muted-foreground">
                {label} changed from <span className="text-foreground">{from}</span> to{" "}
                <span className="text-foreground">{to}</span>
              </p>
            ))}
            <p className="text-[11.5px] text-muted-foreground">{formatWhen(entry.at)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function OrderDetail({
  order,
  viewer,
  busy,
  onEvent,
  buyerGone = false,
  recovery = null,
  onReconcile,
  onOutcome,
  onCorrect,
}: {
  order: PurchaseOrder;
  viewer: Viewer;
  busy: BusyAction | null;
  onEvent: SendEvent;
  /** The approver buying it can't anymore. Everyone on the team is told. */
  buyerGone?: boolean;
  /** From a fresh orderById read; only owners ever get one. */
  recovery?: OrderRecovery;
  onReconcile?: SendReconcile;
  onOutcome?: SendOutcome;
  onCorrect?: SendCorrection;
}) {
  const bought = order.orderNumber !== undefined;
  const reconcile = recovery && onReconcile ? (
    <ReconcilePanel order={order} recovery={recovery} busy={busy} onReconcile={onReconcile} />
  ) : null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-start gap-2">
        <StatusPill status={order.status} />
        <h2 className="text-[16px]/6 font-semibold tracking-tight break-words">{order.title}</h2>
      </div>
      <OrderFacts order={order} buyerGone={buyerGone || recovery === "abandoned"} />
      {recovery === "abandoned" ? (
        reconcile
      ) : (
        <>
          <OrderActions
            order={order}
            viewer={viewer}
            busy={busy}
            onEvent={onEvent}
            buyerGone={buyerGone}
            canReconcile={recovery === "over_limit" && !!onReconcile}
          />
          {reconcile}
        </>
      )}
      {viewer.canApprove && bought && onOutcome && (
        <OutcomePanel order={order} busy={busy} onOutcome={onOutcome} />
      )}
      {viewer.canApprove && bought && onCorrect && (
        <CorrectPanel order={order} busy={busy} onCorrect={onCorrect} />
      )}
      <section className="flex flex-col gap-3">
        <h3 className="text-[13px] font-semibold tracking-tight">History</h3>
        <OrderHistory history={order.history} />
      </section>
    </div>
  );
}
