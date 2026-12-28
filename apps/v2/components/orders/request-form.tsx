"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Listing } from "@whirl/backend/convex/storeSearch/listings";

import { Button } from "@/components/ui/button";
import { DialogStickyFooter } from "@/components/ui/dialog";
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
   one, what it is, how many, the most it may cost and where it goes. Submitting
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

/** How long a send runs before the form says so and offers a way out. */
const SLOW_SEND_MS = 5_000;

export function RequestForm({
  initial,
  storeSearch = false,
  droppedUrl,
  pending,
  refused,
  onSubmit,
  onCancel,
  onSlow,
  onSent,
  onPendingFailed,
  onStartAnother,
  onDraftChange,
}: {
  initial: RequestDraft;
  /** Puts a store search above the fields, for a form that starts without a
   *  product. A form opened from a product in the chat never has one. */
  storeSearch?: boolean;
  /** A prefilled link was refused, so the field starts empty on purpose. */
  droppedUrl?: boolean;
  /** An earlier send of exactly this form that is still waiting. */
  pending?: Promise<void>;
  /** Why the server refused exactly this form after it had closed. */
  refused?: unknown;
  onSubmit: (input: RequestInput, draft: RequestDraft) => Promise<void>;
  /** Also closes a form whose send is taking a while. The send carries on. */
  onCancel: () => void;
  /** The send is taking a while, and the form says that it can be closed.
   *  Leave it out where nothing keeps the draft or tells how the send went
   *  once the form is gone. */
  onSlow?: () => void;
  /** The request was filed and this form is still open. */
  onSent?: () => void;
  onPendingFailed?: (pending: Promise<void>) => void;
  /** Leaves the waiting send alone and opens a fresh form with a new key. */
  onStartAnother?: () => void;
  /** Every edit, so the panel can keep the draft if Orders falls over. */
  onDraftChange?: (draft: RequestDraft) => void;
}) {
  const [draft, setDraft] = useState<RequestDraft>(initial);
  const [errors, setErrors] = useState<DraftErrors>(
    droppedUrl ? { url: `That link isn't from ${storeList()}. Paste a US product link from one of them.` } : {},
  );
  const [failure, setFailure] = useState<string | null>(
    refused === undefined ? null : orderErrorText(refused, SEND_FALLBACK),
  );
  const [saving, setSaving] = useState(pending !== undefined);
  /** The send is taking a while, so the form says so. Closing is safe
   *  meanwhile: it keeps going, and New request picks it back up. */
  const [waiting, setWaiting] = useState(pending !== undefined);
  const unlock = useCallback((error: unknown) => {
    setFailure(orderErrorText(error, SEND_FALLBACK));
    setWaiting(false);
    setSaving(false);
  }, []);
  /* What became of the send stands above the buttons and pushes them down. On
     a phone that's out of sight, also when the form opens with it. */
  const footer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (waiting || failure) footer.current?.scrollIntoView({ block: "nearest" });
  }, [waiting, failure]);

  /* A reopened send stays locked until it settles. Success closes the form;
     a failure filed nothing, so the fields open up again. */
  const callbacks = useRef({ onSent, onPendingFailed, onSlow });
  useEffect(() => {
    callbacks.current = { onSent, onPendingFailed, onSlow };
  });
  /* Told once, and never after the form is gone: a send can outlast it, and a
     link that arrives meanwhile hands the form its own send as pending. */
  const over = useRef(false);
  useEffect(() => {
    over.current = false;
    return () => {
      over.current = true;
    };
  }, []);
  const finish = useCallback(() => {
    if (over.current) return;
    over.current = true;
    callbacks.current.onSent?.();
  }, []);
  const closable = onSlow !== undefined;
  useEffect(() => {
    if (!saving || !closable) return;
    const timer = setTimeout(() => {
      setWaiting(true);
      callbacks.current.onSlow?.();
    }, SLOW_SEND_MS);
    return () => clearTimeout(timer);
  }, [saving, closable]);
  useEffect(() => {
    if (!pending) return;
    let live = true;
    pending.then(
      () => {
        if (live) finish();
      },
      (error: unknown) => {
        if (!live) return;
        callbacks.current.onPendingFailed?.(pending);
        unlock(error);
      },
    );
    return () => {
      live = false;
    };
  }, [pending, unlock, finish]);

  /* Once sent, the fields hold still until the answer comes back, so what's
     on screen is exactly what was filed, even after a quick Enter. */
  const set = <K extends keyof RequestDraft>(key: K, value: RequestDraft[K]) => {
    const next = editDraft(draft, key, value, saving);
    setDraft(next);
    onDraftChange?.(next);
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  };

  /** Both of a product's fields in one edit, so neither overwrites the other. */
  const choose = ({ url, title }: Listing) => {
    const next = { ...draft, url, title };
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
      unlock(error);
      return;
    }
    finish();
  };

  const form = (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Product link" hint={`A US product page from ${storeList()}`} error={errors.url}>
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

      <DialogStickyFooter ref={footer} className="block">
        {failure && (
          <p role="alert" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
            {failure}
          </p>
        )}
        <div role="status">
          {waiting && (
            <p className="mb-4 rounded-lg bg-well px-3 py-2 text-[12.5px]/5 text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline)]">
              {pending ? "Your last request" : "Your request"} is still sending. It finishes on its own once the
              connection is back, so there&apos;s no need to send it again. You can close this, but keep this tab open.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {waiting && onStartAnother && (
            <Button type="button" variant="outline" size="sm" className={`mr-auto ${TOUCH_BUTTON}`} onClick={onStartAnother}>
              Start another request
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={saving && !waiting} className={TOUCH_BUTTON} onClick={onCancel}>
            {waiting ? "Close" : "Cancel"}
          </Button>
          <Button type="submit" size="sm" disabled={saving} className={`min-w-[120px] ${TOUCH_BUTTON}`}>
            {saving ? <Spinner /> : "Send for approval"}
          </Button>
        </div>
      </DialogStickyFooter>
    </form>
  );

  /* The search is a form of its own, and forms can't nest. */
  if (!storeSearch) return form;
  return (
    <div className="flex flex-col gap-4">
      <FindProduct link={draft.url} locked={saving} onChoose={choose} />
      {form}
    </div>
  );
}
