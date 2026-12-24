"use client";

import { useState } from "react";
import { IconInfoCircleFilled } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { orderErrorText } from "./order-errors";
import { ManualCheckoutNote } from "./checkout-notice";
import { Field, TEXTAREA_CLASS, TOUCH_BUTTON } from "./form-bits";
import {
  ORDER_LIMITS,
  storeList,
  validateDraft,
  type DraftErrors,
  type RequestDraft,
  type RequestInput,
} from "./order-model";

/* Ask for something to be bought: a product link from a supported store,
   what it is, how many, the most it may cost and where it goes. Submitting
   only files the request. Nobody is charged and nothing is ordered until an
   approver buys it by hand on the store's site. */

/** The draft after one field edit. A locked draft (a send in flight) stays put. */
export function editDraft<K extends keyof RequestDraft>(
  draft: RequestDraft,
  key: K,
  value: RequestDraft[K],
  locked: boolean,
): RequestDraft {
  return locked ? draft : { ...draft, [key]: value };
}

export function RequestForm({
  initial,
  droppedUrl,
  onSubmit,
  onCancel,
}: {
  initial: RequestDraft;
  /** A prefilled link was refused, so the field starts empty on purpose. */
  droppedUrl?: boolean;
  onSubmit: (input: RequestInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<RequestDraft>(initial);
  const [errors, setErrors] = useState<DraftErrors>(
    droppedUrl ? { url: `That link isn't from ${storeList()}. Paste a US product link from one of them.` } : {},
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /* Once sent, the fields hold still until the answer comes back, so what's
     on screen is exactly what was filed, even after a quick Enter. */
  const set = <K extends keyof RequestDraft>(key: K, value: RequestDraft[K]) => {
    setDraft((current) => editDraft(current, key, value, saving));
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const submit = async () => {
    if (saving) return;
    const result = validateDraft(draft);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setSaving(true);
    setFailure(null);
    try {
      await onSubmit(result.input);
    } catch (error) {
      setFailure(orderErrorText(error, "Couldn't send that request. Try again."));
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex gap-2.5 rounded-lg bg-well px-3 py-2.5 text-[12.5px]/5 text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline)]">
        <IconInfoCircleFilled size={16} className="mt-0.5 shrink-0 text-foreground/60" />
        <p>
          Works with US product pages from <span className="font-medium text-foreground">{storeList()}</span>.
          Open the item on the store&apos;s site and copy the link from the address bar.
        </p>
      </div>

      <Field label="Product link" error={errors.url}>
        <Input
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={draft.url}
          onChange={(event) => set("url", event.target.value)}
          placeholder="https://www.homedepot.com/p/..."
          maxLength={ORDER_LIMITS.url}
          readOnly={saving}
          aria-invalid={errors.url ? true : undefined}
        />
      </Field>

      <Field label="What is it?" error={errors.title}>
        <Input
          value={draft.title}
          onChange={(event) => set("title", event.target.value)}
          placeholder="Replacement door gasket, 24 x 30"
          maxLength={ORDER_LIMITS.title}
          readOnly={saving}
          aria-invalid={errors.title ? true : undefined}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Quantity" error={errors.quantity}>
          <Input
            inputMode="numeric"
            value={draft.quantity}
            onChange={(event) => set("quantity", event.target.value.replace(/\D/g, "").slice(0, 3))}
            readOnly={saving}
            aria-invalid={errors.quantity ? true : undefined}
          />
        </Field>
        <Field label="Spend up to" hint="Total, with tax and shipping" error={errors.maxPrice}>
          <Input
            inputMode="decimal"
            value={draft.maxPrice}
            onChange={(event) => set("maxPrice", event.target.value)}
            placeholder="$0.00"
            readOnly={saving}
            aria-invalid={errors.maxPrice ? true : undefined}
          />
        </Field>
      </div>

      <Field label="Ship to" hint="Saved as one line; line breaks become commas" error={errors.shipTo}>
        <textarea
          rows={2}
          value={draft.shipTo}
          onChange={(event) => set("shipTo", event.target.value.slice(0, ORDER_LIMITS.shipTo))}
          placeholder="Store name, street, city, state, ZIP"
          maxLength={ORDER_LIMITS.shipTo}
          readOnly={saving}
          aria-invalid={errors.shipTo ? true : undefined}
          className={TEXTAREA_CLASS}
        />
      </Field>

      <Field label="PO number" hint="Optional" error={errors.po}>
        <Input
          value={draft.po}
          onChange={(event) => set("po", event.target.value)}
          maxLength={ORDER_LIMITS.po}
          readOnly={saving}
          aria-invalid={errors.po ? true : undefined}
        />
      </Field>

      <ManualCheckoutNote />

      {failure && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          {failure}
        </p>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={saving} className={TOUCH_BUTTON} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving} className={`min-w-[120px] ${TOUCH_BUTTON}`}>
          {saving ? <Spinner /> : "Send for approval"}
        </Button>
      </div>
    </form>
  );
}
