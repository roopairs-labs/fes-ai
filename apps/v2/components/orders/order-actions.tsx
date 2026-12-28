"use client";

import { useId, useState } from "react";
import {
  IconCheck,
  IconExternalLink,
  IconPackage,
  IconReceipt,
  IconTruckDelivery,
} from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ManualCheckoutNote } from "./checkout-notice";
import { ArmButton, Field, TOUCH_BUTTON } from "./form-bits";
import {
  approverName,
  availableEvents,
  formatCents,
  ORDER_LIMITS,
  overLimitText,
  parseDollars,
  storeHost,
  validateRecord,
  validateShip,
  type BusyAction,
  type OrderEvent,
  type Viewer,
} from "./order-model";
import type { PurchaseOrder } from "./use-orders";

/* What the viewer can do next with one order, and nothing they can't. Every
   button sends one event and stays disabled until the server answers, so a
   double tap can't approve or record twice. */

export type EventExtras = {
  confirmedNotPlaced?: boolean;
  orderNumber?: string;
  totalCents?: number;
  carrier?: string;
  trackingNumber?: string;
};

export type SendEvent = (event: OrderEvent, extras?: EventExtras) => Promise<boolean>;

export function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3.5">
      <h3 className="text-[13px] font-semibold tracking-tight">{title}</h3>
      {children}
    </section>
  );
}

function Waiting({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-xl bg-well px-3.5 py-3 text-[12.5px]/5 text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline)]">
      {children}
    </p>
  );
}

export function InlineError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-[12px] text-destructive">
      {message}
    </p>
  );
}

export function OrderActions({
  order,
  viewer,
  buyerGone = false,
  canReconcile = false,
  busy,
  onEvent,
}: {
  order: PurchaseOrder;
  viewer: Viewer;
  buyerGone?: boolean;
  canReconcile?: boolean;
  busy: BusyAction | null;
  onEvent: SendEvent;
}) {
  const events = availableEvents(order, viewer);
  const can = (event: OrderEvent) => events.includes(event);
  const locked = busy !== null;

  const cancel = can("cancel") && order.status === "requested" ? (
    <ArmButton
      label={order.status === "requested" && !viewer.canApprove ? "Cancel request" : "Cancel"}
      confirmLabel="Cancel it?"
      busy={busy === "cancel"}
      disabled={locked}
      onConfirm={() => void onEvent("cancel")}
    />
  ) : null;

  switch (order.status) {
    case "requested":
      if (!can("approve")) {
        return (
          <div className="flex flex-col gap-2">
            <Waiting>Waiting on someone who can approve purchases for your team.</Waiting>
            {cancel && <div className="flex justify-end">{cancel}</div>}
          </div>
        );
      }
      return (
        <Panel title="Review this request">
          <p className="text-[12.5px]/5 text-muted-foreground">
            Check the product page and the spending limit. Approving doesn&apos;t buy anything yet.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {cancel}
            <ArmButton
              label="Decline"
              confirmLabel="Decline it?"
              busy={busy === "decline"}
              disabled={locked}
              onConfirm={() => void onEvent("decline")}
            />
            <Button
              size="sm"
              disabled={locked}
              className={`min-w-[96px] ${TOUCH_BUTTON}`}
              onClick={() => void onEvent("approve")}
            >
              {busy === "approve" ? <Spinner /> : <><IconCheck data-icon="inline-start" />Approve up to {formatCents(order.maxCents)}</>}
            </Button>
          </div>
        </Panel>
      );

    case "approved": {
      if (can("record")) {
        return (
          <CheckoutPanel
            order={order}
            busy={busy}
            onEvent={onEvent}
            canCancel={can("cancel")}
            canReconcile={canReconcile}
          />
        );
      }
      if (buyerGone) {
        return (
          <Waiting>
            <span className="font-medium text-foreground">Nobody is buying this anymore.</span> It may
            already be ordered, so an owner needs to check what happened before anyone buys it.
          </Waiting>
        );
      }
      const buyer = approverName(order.history) ?? "The approver";
      return (
        <Waiting>
          {viewer.canApprove ? (
            <>
              <span className="font-medium text-foreground">{buyer} is buying this.</span> Don&apos;t order
              it yourself, or it&apos;ll arrive twice. They&apos;ll record the order here once it&apos;s placed.
            </>
          ) : (
            <>
              Approved. <span className="font-medium text-foreground">{buyer}</span> is buying it on the
              store&apos;s site.
            </>
          )}
        </Waiting>
      );
    }

    case "ordered":
      if (!can("ship")) return <Waiting>Ordered. Tracking shows up here once it ships.</Waiting>;
      return <ShipPanel busy={busy} onEvent={onEvent} />;

    case "shipped":
      if (!can("deliver")) return <Waiting>On its way. An approver marks it delivered when it lands.</Waiting>;
      return (
        <Panel title="Did it arrive?">
          <div className="flex justify-end">
            <Button size="sm" disabled={locked} className={`min-w-[128px] ${TOUCH_BUTTON}`} onClick={() => void onEvent("deliver")}>
              {busy === "deliver" ? <Spinner /> : <><IconPackage data-icon="inline-start" />Mark delivered</>}
            </Button>
          </div>
        </Panel>
      );

    default:
      return null;
  }
}

/* Approved: the only place the store link becomes a checkout step. */
function CheckoutPanel({
  order,
  busy,
  onEvent,
  canCancel,
  canReconcile,
}: {
  order: PurchaseOrder;
  busy: BusyAction | null;
  onEvent: SendEvent;
  canCancel: boolean;
  canReconcile: boolean;
}) {
  const [orderNumber, setOrderNumber] = useState("");
  const [nothingPlaced, setNothingPlaced] = useState(false);
  const [total, setTotal] = useState("");
  const [error, setError] = useState<string | null>(null);
  const store = storeHost(order.url);
  const typedTotal = parseDollars(total);
  /* The live hint and a submit error never show together: one message at a time. */
  const overLimit = typedTotal !== null && typedTotal > order.maxCents && !error;

  const record = async () => {
    const result = validateRecord({ orderNumber, total }, order.maxCents, canReconcile);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    await onEvent("record", { orderNumber: result.orderNumber, totalCents: result.totalCents });
  };

  return (
    <Panel title="You're the buyer">
      <p className="text-[12.5px]/5 text-muted-foreground">
        You approved it, so it&apos;s yours to buy. The rest of the team sees you&apos;re handling it
        and won&apos;t order it too.
      </p>
      <ol className="flex list-decimal flex-col gap-1 pl-4 text-[12.5px]/5 text-muted-foreground marker:text-foreground/50">
        <li>
          Open the product on {store} and check out with your team&apos;s account. Keep it at or
          under {formatCents(order.maxCents)}.
        </li>
        <li>Come back and add the order number and what you paid.</li>
      </ol>
      <Button
        size="sm"
        variant="outline"
        className={`self-start ${TOUCH_BUTTON}`}
        render={<a href={order.url} target="_blank" rel="noopener noreferrer" />}
        nativeButton={false}
      >
        <IconExternalLink data-icon="inline-start" />
        Open on {store}
      </Button>
      <ManualCheckoutNote />
      <form
        noValidate
        className="flex flex-col gap-3 border-t border-border pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void record();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label="Store order number">
            <Input
              value={orderNumber}
              onChange={(event) => {
                setOrderNumber(event.target.value);
                setError(null);
              }}
              maxLength={ORDER_LIMITS.orderNumber}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Total paid">
            <Input
              inputMode="decimal"
              value={total}
              onChange={(event) => {
                setTotal(event.target.value);
                setError(null);
              }}
              placeholder="$0.00"
            />
          </Field>
        </div>
        {overLimit && (
          <p className="text-[12px] text-amber-700 dark:text-amber-300">
            {overLimitText(order.maxCents, canReconcile)}
          </p>
        )}
        <InlineError message={error} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy !== null} className={`min-w-[128px] ${TOUCH_BUTTON}`}>
            {busy === "record" ? <Spinner /> : <><IconReceipt data-icon="inline-start" />Record order</>}
          </Button>
        </div>
      </form>
      {canCancel && (
        <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-start gap-2 text-[12.5px]/5 text-muted-foreground coarse:items-center coarse:py-1.5">
            <input
              type="checkbox"
              checked={nothingPlaced}
              onChange={(event) => setNothingPlaced(event.target.checked)}
              className="mt-0.5 size-3.5 shrink-0 accent-[var(--primary)] coarse:mt-0 coarse:size-5"
            />
            <span>I haven&apos;t placed an order for this on {store}.</span>
          </label>
          <ArmButton
            label="Cancel request"
            confirmLabel="Cancel it?"
            busy={busy === "cancel"}
            disabled={busy !== null || !nothingPlaced}
            onConfirm={() => void onEvent("cancel", { confirmedNotPlaced: nothingPlaced })}
          />
        </div>
      )}
    </Panel>
  );
}

const CARRIERS = ["UPS", "FedEx", "USPS", "DHL"];

function ShipPanel({ busy, onEvent }: { busy: BusyAction | null; onEvent: SendEvent }) {
  const listId = useId();
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [error, setError] = useState<string | null>(null);

  const ship = async () => {
    const result = validateShip({ carrier, trackingNumber });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    await onEvent("ship", { carrier: result.carrier, trackingNumber: result.trackingNumber });
  };

  return (
    <Panel title="Add tracking">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void ship();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
          <Field label="Carrier">
            <Input
              list={listId}
              value={carrier}
              onChange={(event) => {
                setCarrier(event.target.value);
                setError(null);
              }}
              maxLength={ORDER_LIMITS.carrier}
              placeholder="UPS"
            />
            <datalist id={listId}>
              {CARRIERS.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </Field>
          <Field label="Tracking number">
            <Input
              value={trackingNumber}
              onChange={(event) => {
                setTrackingNumber(event.target.value);
                setError(null);
              }}
              maxLength={ORDER_LIMITS.trackingNumber}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        </div>
        <InlineError message={error} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            className={TOUCH_BUTTON}
            onClick={() => void onEvent("deliver")}
          >
            {busy === "deliver" ? <Spinner /> : "Already delivered"}
          </Button>
          <Button type="submit" size="sm" disabled={busy !== null} className={`min-w-[128px] ${TOUCH_BUTTON}`}>
            {busy === "ship" ? <Spinner /> : <><IconTruckDelivery data-icon="inline-start" />Mark shipped</>}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
