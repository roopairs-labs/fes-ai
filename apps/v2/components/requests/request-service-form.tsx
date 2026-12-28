"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { IconCircleCheckFilled, IconPhoneFilled } from "@tabler/icons-react";
import {
  LIMITS,
  normalizeServiceRequest,
  SERVICE_REQUEST_URGENCIES,
  URGENCY_LABELS,
  type ServiceRequestCompany,
  type ServiceRequestInput,
  type ServiceRequestUrgency,
} from "@whirl/backend/convex/serviceRequests/validators";

import { Button } from "@/components/ui/button";
import { DialogStickyFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatPhone, telHref } from "@/components/thread/fes/fes-format";
import { closeArtifactPanel } from "@/lib/artifact-panel";
import { teamErrorText } from "@/lib/team-access";
import { NOT_SAVED_LINE, NOT_SENT_LINE, RECORDED_LINE, STILL_SAVING_LINE } from "./request-copy";

/* The Request service form. Prefilled from the card (company, phone, and
   brand or ZIP when the search itself was given them, plus the signed-in
   person's own name); the person reviews, fills the rest and clicks
   Submit. Nothing here submits on its own: no effect calls onSubmit, only
   the form's submit event does. */

export type RequestPrefill = {
  equipment?: string;
  brand?: string;
  model?: string;
  zip?: string;
};

export type RequestFields = {
  equipment: string;
  brand: string;
  model: string;
  problem: string;
  urgency: ServiceRequestUrgency | "";
  siteName: string;
  zip: string;
  contactName: string;
  contactPhone: string;
};

export function initialFields(prefill: RequestPrefill = {}, contactName = ""): RequestFields {
  return {
    equipment: prefill.equipment ?? "",
    brand: prefill.brand ?? "",
    model: prefill.model ?? "",
    problem: "",
    urgency: "",
    siteName: "",
    zip: prefill.zip ?? "",
    contactName,
    contactPhone: "",
  };
}

/** Opens the Requests page the way the menu does (lib/view.tsx). When Next opens
 *  it, a new release makes that a full page load, and an incognito chat is gone
 *  after one. That chat stays open behind the page, and so would its side panel,
 *  which covers a phone's whole screen. */
const openRequests = (event: { preventDefault: () => void }) => {
  event.preventDefault();
  closeArtifactPanel();
  window.history.pushState(null, "", "/requests");
};

/** The create args, or the first problem to show. Same rules as the server. */
export function buildRequest(
  fields: RequestFields,
  company: ServiceRequestCompany,
): { ok: true; value: ServiceRequestInput } | { ok: false; message: string } {
  if (!fields.urgency) return { ok: false, message: "Pick how urgent it is." };
  const checked = normalizeServiceRequest({
    company,
    equipment: fields.equipment,
    brand: fields.brand,
    model: fields.model,
    problem: fields.problem,
    urgency: fields.urgency,
    siteName: fields.siteName,
    zip: fields.zip,
    contactName: fields.contactName,
    contactPhone: fields.contactPhone,
  });
  return checked.ok ? checked : { ok: false, message: checked.message };
}

export function CallCompany({ company }: { company: ServiceRequestCompany }) {
  const tel = telHref(company.phone);
  if (!tel) {
    // A number spelled with letters can be read out but not dialed from a link.
    const text = company.phone ? formatPhone(company.phone) : `No phone on file for ${company.name}.`;
    return <span className="text-[13px] text-muted-foreground">{text}</span>;
  }
  return (
    <a href={tel} className="inline-flex items-center gap-1.5 text-[13px] font-medium underline underline-offset-2">
      <IconPhoneFilled size={14} />
      Call {company.name}
    </a>
  );
}

/** Takes over the focus from the form it replaces, or from the edge of the dialog:
 *  Tab rests there for a frame, and the field it would go to next is gone. A dialog
 *  that opens with this leaves the focus on its button for now, to give it back
 *  there on closing. */
const takeOverFocus = (node: HTMLElement | null) => {
  const focused = document.activeElement;
  if (focused === document.body || focused?.hasAttribute("data-base-ui-focus-guard")) {
    node?.focus({ preventScroll: true });
  }
};

export function RequestRecorded({ company, onDone, onAnother }: {
  company: ServiceRequestCompany; onDone: () => void; onAnother?: () => void;
}) {
  return (
    <div ref={takeOverFocus} tabIndex={-1} className="flex flex-col items-start gap-2 outline-none" role="status">
      <IconCircleCheckFilled size={24} />
      <p className="text-sm font-medium">{RECORDED_LINE}</p>
      <p className="text-[13px] text-muted-foreground">{NOT_SENT_LINE}</p>
      <CallCompany company={company} />
      <Link href="/requests" prefetch={false} onNavigate={openRequests} className="text-[13px] underline">
        View team requests
      </Link>
      {onAnother && <Button variant="outline" onClick={onAnother}>Start another job</Button>}
      <Button onClick={onDone} className="mt-2 self-end">
        Done
      </Button>
    </div>
  );
}

const bringIntoView = (node: HTMLElement | null) => node?.scrollIntoView({ block: "nearest" });

/** A save that is taking a while. It carries on without the form, so the
 *  person can leave. */
export function StillSaving({ onClose }: { onClose: () => void }) {
  return (
    <div ref={bringIntoView} className="flex scroll-mb-5 items-center justify-between gap-3">
      <p role="status" className="text-[12.5px] text-muted-foreground">
        {STILL_SAVING_LINE}
      </p>
      <Button type="button" variant="outline" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}

const FIELD = "flex flex-col gap-1 text-[13px]";

function Problem({ children }: { children: string }) {
  return (
    <p role="alert" className="text-[13px] text-destructive">
      {children}
    </p>
  );
}

/** A visible mark for a field the request can't go without. The input's own
 *  `required` tells assistive tech and the browser, so this stays hidden from it. */
function Needed() {
  return (
    <span aria-hidden="true" className="text-muted-foreground">
      {" *"}
    </span>
  );
}

export function RequestServiceForm({
  company,
  prefill,
  defaultContactName = "",
  draft,
  refused,
  saving = false,
  slow = false,
  onType,
  onSubmit,
  onCancel,
}: {
  company: ServiceRequestCompany;
  prefill?: RequestPrefill;
  defaultContactName?: string;
  /** What was typed here before the form was closed without sending it. */
  draft?: RequestFields;
  /** This request was refused after its form had closed: show what was typed, and why. */
  refused?: { sent: ServiceRequestInput; problem?: string };
  saving?: boolean;
  /** The save has run long enough to say so and offer a way out. */
  slow?: boolean;
  onType?: (fields: RequestFields) => void;
  onSubmit: (value: ServiceRequestInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [fields, setFields] = useState<RequestFields>(() =>
    refused ? { ...initialFields(), ...refused.sent } : (draft ?? initialFields(prefill, defaultContactName)),
  );
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // Shown first, because a reopened dialog starts at the top.
  const [refusal, setRefusal] = useState(refused?.problem);
  const set = (key: keyof RequestFields) => (event: { target: { value: string } }) => {
    const typed = { ...fields, [key]: event.target.value };
    setFields(typed);
    onType?.(typed);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || inFlight.current) return;
    const built = buildRequest(fields, company);
    if (!built.ok) {
      setError(built.message);
      return;
    }
    inFlight.current = true;
    // Saving disables the button with the focus, and Tab could go on to what is behind the dialog.
    event.currentTarget.focus({ preventScroll: true });
    setError(null);
    setRefusal(undefined);
    try {
      await onSubmit(built.value);
    } catch (err) {
      setError(teamErrorText(err, NOT_SAVED_LINE));
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <form onSubmit={submit} tabIndex={-1} aria-label={`Request service from ${company.name}`} className="flex flex-col gap-3 outline-none">
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3">
        {refusal && <Problem>{refusal}</Problem>}
        <div className="rounded-lg bg-foreground/[0.04] px-3 py-2">
          <div className="text-sm font-medium">{company.name}</div>
          {company.sourceLabel && <div className="text-[12px] text-muted-foreground">{company.sourceLabel}</div>}
          <div className="mt-1">
            <CallCompany company={company} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className={FIELD + " col-span-2"}>
            <span>Equipment<Needed /></span>
            <Input name="equipment" required maxLength={LIMITS.equipment} value={fields.equipment} onChange={set("equipment")} placeholder="Walk-in cooler" />
          </label>
          <label className={FIELD}>
            Brand
            <Input name="brand" maxLength={LIMITS.brand} value={fields.brand} onChange={set("brand")} />
          </label>
          <label className={FIELD}>
            Model
            <Input name="model" maxLength={LIMITS.model} value={fields.model} onChange={set("model")} />
          </label>
        </div>
        <label className={FIELD}>
          <span>What&apos;s wrong?<Needed /></span>
          <textarea
            name="problem"
            required
            rows={3}
            minLength={LIMITS.problemMin}
            maxLength={LIMITS.problem}
            value={fields.problem}
            onChange={set("problem")}
            className="w-full rounded-lg bg-transparent px-3 py-2 text-sm ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <fieldset className="flex flex-col gap-1 text-[13px]">
          <legend className="mb-1">How urgent?<Needed /></legend>
          <div className="flex flex-wrap gap-1.5">
            {SERVICE_REQUEST_URGENCIES.map((urgency) => (
              <label
                key={urgency}
                className="relative flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 ring-1 ring-border transition-colors duration-150 has-checked:bg-foreground has-checked:text-surface has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input
                  type="radio"
                  name="urgency"
                  value={urgency}
                  required
                  checked={fields.urgency === urgency}
                  onChange={set("urgency")}
                  className="sr-only"
                />
                {URGENCY_LABELS[urgency]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-2">
          <label className={FIELD}>
            Site name
            <Input name="siteName" maxLength={LIMITS.siteName} value={fields.siteName} onChange={set("siteName")} />
          </label>
          <label className={FIELD}>
            <span>Service ZIP<Needed /></span>
            <Input name="zip" required inputMode="numeric" maxLength={10} value={fields.zip} onChange={set("zip")} />
          </label>
          <label className={FIELD}>
            <span>Contact name<Needed /></span>
            <Input name="contactName" required maxLength={LIMITS.contactName} value={fields.contactName} onChange={set("contactName")} />
          </label>
          <label className={FIELD}>
            <span>Contact phone<Needed /></span>
            <Input name="contactPhone" required type="tel" maxLength={LIMITS.contactPhone} value={fields.contactPhone} onChange={set("contactPhone")} />
          </label>
        </div>
        <p className="text-[12.5px] text-muted-foreground">
          * Required. Submitting records this request for your team. {NOT_SENT_LINE}
        </p>
        {error && <Problem>{error}</Problem>}
        <DialogStickyFooter className="-bottom-5 -mx-5 -mb-5 px-5">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit">
            {saving ? "Saving" : "Submit request"}
          </Button>
        </DialogStickyFooter>
      </fieldset>
      {saving && slow && (
        <div className="pt-5">
          <StillSaving onClose={onCancel} />
        </div>
      )}
    </form>
  );
}
