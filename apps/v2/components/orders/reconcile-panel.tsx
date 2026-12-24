"use client";

import { useRef, useState } from "react";
import { IconChecks } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Field, TOUCH_BUTTON } from "./form-bits";
import { InlineError, Panel } from "./order-actions";
import { orderErrorText } from "./order-errors";
import {
  EMPTY_RECONCILE,
  formatCents,
  ORDER_LIMITS,
  parseDollars,
  validateReconcile,
  type BusyAction,
  type OrderRecovery,
  type ReconcileDraft,
  type ReconcileOutcome,
  type ReconcileResolution,
} from "./order-model";
import type { PurchaseOrder } from "./use-orders";

/* Owner-only clean-up for an approved order whose checkout went sideways.
   Abandoned: the buyer can't buy anymore, so the owner confirms with them
   or the store, then closes it (nothing placed) or records the receipt.
   Over limit: the buyer is still on it; the only exception is a receipt
   already paid above the limit, tucked away under the usual controls. */

export type SendReconcile = (resolution: ReconcileResolution) => Promise<void>;

const OUTCOMES: { value: ReconcileOutcome; label: string }[] = [
  { value: "not_placed", label: "Nothing was placed" },
  { value: "paid", label: "I have the receipt" },
];

export function ReconcilePanel({
  order,
  recovery,
  busy,
  onReconcile,
}: {
  order: PurchaseOrder;
  recovery: Exclude<OrderRecovery, null>;
  busy: BusyAction | null;
  onReconcile: SendReconcile;
}) {
  const [draft, setDraft] = useState<ReconcileDraft>(EMPTY_RECONCILE);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const overLimit = recovery === "over_limit";
  const paid = overLimit || draft.outcome === "paid";
  const typedTotal = parseDollars(draft.total);
  const overage = paid && typedTotal !== null && typedTotal > order.maxCents && !error;
  const locked = saving || busy !== null;

  const set = <K extends keyof ReconcileDraft>(key: K, value: ReconcileDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  const submit = async () => {
    if (sending.current || busy !== null) return;
    const result = validateReconcile(draft, recovery, order.maxCents);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      await onReconcile(result.resolution);
    } catch (failure) {
      setError(orderErrorText(failure, "Couldn't reconcile that order. Try again."));
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };

  const form = (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="flex cursor-pointer items-start gap-2 text-[12.5px]/5 text-muted-foreground coarse:items-center coarse:py-1.5">
        <input
          type="checkbox"
          checked={draft.confirmed}
          onChange={(event) => set("confirmed", event.target.checked)}
          className="mt-0.5 size-3.5 shrink-0 accent-[var(--primary)] coarse:mt-0 coarse:size-5"
        />
        <span>I confirmed what happened with the buyer or the store.</span>
      </label>
      {!overLimit && (
        <div role="radiogroup" aria-label="What happened" className="flex flex-wrap gap-x-4 gap-y-2">
          {OUTCOMES.map(({ value, label }) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 text-[13px] coarse:py-1.5">
              <input
                type="radio"
                name={`reconcile-${order._id}`}
                checked={draft.outcome === value}
                onChange={() => set("outcome", value)}
                className="size-3.5 accent-[var(--primary)] coarse:size-5"
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {paid && (
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label="Store order number">
            <Input
              value={draft.orderNumber}
              onChange={(event) => set("orderNumber", event.target.value)}
              maxLength={ORDER_LIMITS.orderNumber}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label="Total paid">
            <Input
              inputMode="decimal"
              value={draft.total}
              onChange={(event) => set("total", event.target.value)}
              placeholder="$0.00"
            />
          </Field>
        </div>
      )}
      {overage && typedTotal !== null && (
        <p className="text-[12px] text-amber-700 dark:text-amber-300">
          That&apos;s {formatCents(typedTotal - order.maxCents)} over the {formatCents(order.maxCents)} limit.
          It&apos;s recorded as paid, and the history marks it reconciled.
        </p>
      )}
      <InlineError message={error} />
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={locked} className={`min-w-[128px] ${TOUCH_BUTTON}`}>
          {saving || busy === "reconcile" ? (
            <Spinner />
          ) : (
            <>
              <IconChecks data-icon="inline-start" />
              {paid ? "Record receipt" : "Close request"}
            </>
          )}
        </Button>
      </div>
    </form>
  );

  if (overLimit) {
    return (
      <details className="group rounded-xl border border-border px-3.5 py-3 text-[13px]">
        <summary className="cursor-pointer font-medium tracking-tight">Already paid over the limit?</summary>
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-[12.5px]/5 text-muted-foreground">
            The buyer still handles this checkout. Use this only to record a receipt that was already
            paid above {formatCents(order.maxCents)}. It doesn&apos;t cancel the request or hand it to
            someone else.
          </p>
          {form}
        </div>
      </details>
    );
  }

  return (
    <Panel title="Reconcile checkout">
      <p className="text-[12.5px]/5 text-muted-foreground">
        The buyer can&apos;t finish this purchase anymore, and nobody else should order it yet. Check
        with them or the store first: close it only if nothing was placed, or record the receipt, even if
        the total was $0.00.
      </p>
      {form}
    </Panel>
  );
}
