"use client";

import { useEffect, useRef, useState } from "react";
import { IconPencil } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  afterRefusal,
  asTyped,
  CORRECTION_LABELS,
  NO_EDITS,
  recordedOn,
  typeOver,
  validateCorrection,
  type CorrectionField,
  type Corrections,
} from "./correction";
import { Disclosure, Field, TOUCH_BUTTON } from "./form-bits";
import { InlineError } from "./order-actions";
import { orderErrorText } from "./order-errors";
import { formatCents, ORDER_LIMITS, parseDollars, type BusyAction } from "./order-model";
import type { PurchaseOrder } from "./use-orders";

/* A wrong order number, total or tracking number, fixed on the order itself.
   Fields nobody typed in follow the live order. A field someone typed in is
   sent with the value they were looking at, so the server can say when it
   changed under them. */

/** True once it's saved. A refusal throws, and the form shows why. */
export type SendCorrection = (changes: Corrections) => Promise<boolean>;

export function CorrectPanel({
  order,
  busy,
  onCorrect,
}: {
  order: PurchaseOrder;
  busy: BusyAction | null;
  onCorrect: SendCorrection;
}) {
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState(NO_EDITS);
  const [error, setError] = useState<string | null>(null);
  const summary = useRef<HTMLElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const live = recordedOn(order);
  const latest = useRef(live);
  useEffect(() => {
    latest.current = live;
  });
  const tracked = order.trackingNumber !== undefined;
  const saving = busy === "correct";
  const typedTotal = edits.typed.totalCents === undefined ? null : parseDollars(edits.typed.totalCents);
  const overLimit = typedTotal !== null && typedTotal > order.maxCents && !error;

  const input = (field: CorrectionField) => ({
    value: edits.typed[field] ?? asTyped(live, field),
    readOnly: saving,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setEdits((current) => typeOver(current, live, field, value));
      setError(null);
    },
  });

  const save = async () => {
    const result = validateCorrection(live, edits);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    try {
      if (!(await onCorrect(result.changes))) return;
      /* Closing the form would drop its focus. Someone already typing
         elsewhere keeps theirs. */
      const { activeElement } = document;
      const stillHere = activeElement === document.body || form.current?.contains(activeElement);
      setEdits(NO_EDITS);
      setOpen(false);
      if (stillHere) summary.current?.focus();
    } catch (failure) {
      setEdits((current) => afterRefusal(current, latest.current, failure));
      setError(orderErrorText(failure, "Couldn't save that correction. Try again."));
      setOpen(true);
    }
  };

  return (
    <Disclosure
      summary={tracked ? "Wrong order number, total or tracking?" : "Wrong order number or total?"}
      summaryRef={summary}
      open={open}
      onOpenChange={setOpen}
    >
      <p className="text-[12.5px]/5 text-muted-foreground">
        Fix it here. The history keeps the old value and who changed it.
      </p>
      <form
        ref={form}
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void save();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label={CORRECTION_LABELS.orderNumber}>
            <Input
              {...input("orderNumber")}
              maxLength={ORDER_LIMITS.orderNumber}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field label={CORRECTION_LABELS.totalCents}>
            <Input {...input("totalCents")} inputMode="decimal" placeholder="$0.00" />
          </Field>
        </div>
        {tracked && (
          <div className="grid gap-3 sm:grid-cols-[9rem_1fr]">
            <Field label={CORRECTION_LABELS.carrier}>
              <Input {...input("carrier")} maxLength={ORDER_LIMITS.carrier} />
            </Field>
            <Field label={CORRECTION_LABELS.trackingNumber}>
              <Input
                {...input("trackingNumber")}
                maxLength={ORDER_LIMITS.trackingNumber}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </div>
        )}
        {overLimit && typedTotal !== null && (
          <p className="text-[12px] text-amber-700 dark:text-amber-300">
            That&apos;s {formatCents(typedTotal - order.maxCents)} over the {formatCents(order.maxCents)} limit,
            so only your team&apos;s owner can save it.
          </p>
        )}
        <InlineError message={error} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy !== null} className={`min-w-[128px] ${TOUCH_BUTTON}`}>
            {saving ? <Spinner /> : <><IconPencil data-icon="inline-start" />Save correction</>}
          </Button>
        </div>
      </form>
    </Disclosure>
  );
}
