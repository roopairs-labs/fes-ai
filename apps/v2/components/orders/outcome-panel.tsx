"use client";

import { useState } from "react";
import { IconCheck } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Choices, Disclosure, TOUCH_BUTTON, useFold } from "./form-bits";
import { InlineError } from "./order-actions";
import { orderChanged, orderErrorText } from "./order-errors";
import type { BusyAction } from "./order-model";
import { onItsWay, outcomesFrom, statusSteps, type Outcome } from "./outcome";
import type { PurchaseOrder } from "./use-orders";

/* The way out for a bought order that isn't simply delivered, and the way
   back when that turns out wrong. A pick remembers the history it was made
   on, so it can't undo what a colleague saves in the meantime. */

/** True once it's saved. A refusal throws, and the form shows why. */
export type SendOutcome = (outcome: Outcome, expectedSteps: number) => Promise<boolean>;

export function OutcomePanel({
  order,
  busy,
  onOutcome,
}: {
  order: PurchaseOrder;
  busy: BusyAction | null;
  onOutcome: SendOutcome;
}) {
  const { fold, ...box } = useFold();
  const [pick, setPick] = useState<{ outcome: Outcome; seen: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = outcomesFrom(order.status);
  const picked = options.some(({ value }) => value === pick?.outcome) ? pick : null;

  const save = async () => {
    if (!picked) {
      setError("Pick what happened.");
      return;
    }
    setError(null);
    try {
      if (!(await onOutcome(picked.outcome, picked.seen))) return;
      setPick(null);
      fold();
    } catch (failure) {
      if (orderChanged(failure)) setPick(null);
      setError(orderErrorText(failure, "Couldn't save that. Try again."));
      box.onOpenChange(true);
    }
  };

  return (
    <Disclosure
      {...box}
      summary={onItsWay(order.status) ? "Cancelled, lost or refunded?" : "Status wrong or out of date?"}
    >
      <p className="text-[12.5px]/5 text-muted-foreground">
        This only changes your team&apos;s record. Cancellations and refunds still happen with the store.
      </p>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void save();
        }}
      >
        <Choices
          label="What happened"
          options={options}
          value={picked?.outcome ?? null}
          onChange={(outcome) => {
            setPick({ outcome, seen: statusSteps(order.history) });
            setError(null);
          }}
        />
        <InlineError message={error} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy !== null} className={`min-w-[128px] ${TOUCH_BUTTON}`}>
            {busy === "outcome" ? <Spinner /> : <><IconCheck data-icon="inline-start" />Save status</>}
          </Button>
        </div>
      </form>
    </Disclosure>
  );
}
