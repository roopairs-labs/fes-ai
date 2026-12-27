"use client";

import { useEffect, useRef, useState } from "react";
import type { Listing } from "@whirl/backend/convex/storeSearch/listings";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { orderErrorText } from "./order-errors";
import { ManualCheckoutNote } from "./checkout-notice";
import { FindProduct } from "./find-product";
import { Field, TEXTAREA_CLASS, TOUCH_BUTTON } from "./form-bits";
import {
  ORDER_LIMITS,
  storeList,
  validateDraft,
  type DraftErrors,
  type RequestDraft,
  type RequestInput,
} from "./order-model";

/* Ask for something to be bought: a product found in the stores or a link to
   it, what it is, how many, the most it may cost and where it goes. Submitting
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

const SEND_FALLBACK = "Couldn't send that request. Try again.";

export function RequestForm({
  initial,
  droppedUrl,
  pending,
  onSubmit,
  onCancel,
  onSent,
  onPendingFailed,
  onStartAnother,
  onDraftChange,
}: {
  initial: RequestDraft;
  /** A prefilled link was refused, so the field starts empty on purpose. */
  droppedUrl?: boolean;
  /** An earlier send of exactly this form that is still waiting. */
  pending?: Promise<void>;
  onSubmit: (input: RequestInput, draft: RequestDraft) => Promise<void>;
  onCancel: () => void;
  /** The reopened send landed. */
  onSent?: () => void;
  onPendingFailed?: (pending: Promise<void>) => void;
  /** Leaves the waiting send alone and opens a fresh form with a new key. */
  onStartAnother?: () => void;
  /** Every edit, so the panel can keep the draft if Orders falls over. */
  onDraftChange?: (draft: RequestDraft) => void;
}) {
  const [draft, setDraft] = useState<RequestDraft>(initial);
  const [finding] = useState(initial.url === "");
  /** The name the last chosen product filled in. */
  const [filledTitle, setFilledTitle] = useState("");
  const [errors, setErrors] = useState<DraftErrors>(
    droppedUrl ? { url: `That link isn't from ${storeList()}. Paste a US product link from one of them.` } : {},
  );
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(pending !== undefined);
  /** The reopened send hasn't answered yet. Closing is safe meanwhile: it
   *  keeps going, and New request picks it back up. */
  const [waiting, setWaiting] = useState(pending !== undefined);

  /* A reopened send stays locked until it settles. Success closes the form;
     a failure filed nothing, so the fields open up again. */
  const callbacks = useRef({ onSent, onPendingFailed });
  useEffect(() => {
    callbacks.current = { onSent, onPendingFailed };
  });
  useEffect(() => {
    if (!pending) return;
    let live = true;
    pending.then(
      () => {
        if (live) callbacks.current.onSent?.();
      },
      (error: unknown) => {
        if (!live) return;
        callbacks.current.onPendingFailed?.(pending);
        setFailure(orderErrorText(error, SEND_FALLBACK));
        setWaiting(false);
        setSaving(false);
      },
    );
    return () => {
      live = false;
    };
  }, [pending]);

  /* Once sent, the fields hold still until the answer comes back, so what's
     on screen is exactly what was filed, even after a quick Enter. */
  const set = <K extends keyof RequestDraft>(key: K, value: RequestDraft[K]) => {
    const next = editDraft(draft, key, value, saving);
    setDraft(next);
    onDraftChange?.(next);
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  };

  /** Fills in a product's link, and its name unless the person wrote one. */
  const choose = ({ url, title }: Listing) => {
    const next = { ...draft, url, title: draft.title.trim() && draft.title !== filledTitle ? draft.title : title };
    setFilledTitle(title);
    setDraft(next);
    onDraftChange?.(next);
    setErrors((current) => ({ ...current, url: undefined, title: undefined }));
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
      await onSubmit(result.input, draft);
    } catch (error) {
      setFailure(orderErrorText(error, SEND_FALLBACK));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {finding && <FindProduct locked={saving} onChoose={choose} />}
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field
          label="Product link"
          hint={`${finding ? "Choose a product above, or paste" : "The link to"} a US product page from ${storeList()}`}
          error={errors.url}
        >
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

        {waiting && (
          <p role="status" className="rounded-lg bg-well px-3 py-2 text-[12.5px]/5 text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline)]">
            Your last request is still sending. It finishes on its own once the connection is back,
            so there&apos;s no need to send it again.
          </p>
        )}

        {failure && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
            {failure}
          </p>
        )}

        <div className="flex items-center justify-end gap-2">
          {waiting && onStartAnother && (
            <Button type="button" variant="outline" size="sm" className={`mr-auto ${TOUCH_BUTTON}`} onClick={onStartAnother}>
              Start another request
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={saving && !waiting} className={TOUCH_BUTTON} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving} className={`min-w-[120px] ${TOUCH_BUTTON}`}>
            {saving ? <Spinner /> : "Send for approval"}
          </Button>
        </div>
      </form>
    </div>
  );
}
