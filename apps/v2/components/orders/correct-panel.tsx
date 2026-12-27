"use client";

import { useRef, useState } from "react";
import { IconPencil } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  asTyped,
  CORRECTION_LABELS,
  recordedOn,
  validateCorrection,
  type CorrectionField,
  type Corrections,
  type Recorded,
  type TypedCorrection,
} from "./correction";
import { Disclosure, Field, TOUCH_BUTTON } from "./form-bits";
import { InlineError } from "./order-actions";
import { orderErrorText } from "./order-errors";
import { formatCents, ORDER_LIMITS, parseDollars, type BusyAction } from "./order-model";
import type { PurchaseOrder } from "./use-orders";

/* A wrong order number, total or tracking number, fixed on the order itself.
   Fields nobody typed in follow the live order. A field someone typed in is
   sent with the value they were looking at, so the server can say when it
   changed under them; saving again then replaces what the order says now. */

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
  const [typed, setTyped] = useState<TypedCorrection>({});
  const [seen, setSeen] = useState<Recorded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const summary = useRef<HTMLElement>(null);
  const live = recordedOn(order);
  const tracked = order.trackingNumber !== undefined;
  const saving = busy === "correct";
  const typedTotal = typed.totalCents === undefined ? null : parseDollars(typed.totalCents);
  const overLimit = typedTotal !== null && typedTotal > order.maxCents && !error;

  const input = (field: CorrectionField) => ({
    value: typed[field] ?? asTyped(live, field),
    readOnly: saving,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setSeen((current) => current ?? live);
      setTyped((current) => ({ ...current, [field]: value }));
      setError(null);
    },
  });

  const save = async () => {
    const result = validateCorrection(seen ?? live, typed);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    try {
      if (!(await onCorrect(result.changes))) return;
      setTyped({});
      setSeen(null);
      setOpen(false);
      summary.current?.focus();
    } catch (failure) {
      setSeen(null);
      setError(orderErrorText(failure, "Couldn't save that correction. Try again."));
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
