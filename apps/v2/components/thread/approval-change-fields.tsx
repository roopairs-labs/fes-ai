import { useId } from "react";
import { UNEXPECTED_CHANGES } from "@whirl/backend/convex/agentKit/partialApproval";
import { UNCONFIRMED_CHANGES } from "@whirl/backend/convex/agentKit/partialApprovalOutcome";

import type { SelectableChange } from "@/lib/approval-request";
import type { MessagePhase } from "@/lib/messages";
import { FieldContents, Fields } from "./approval-request";

export function ApprovalChangeFields({
  fields,
  phase,
  selectable,
  disabled,
  selected,
  onToggle,
}: {
  fields: SelectableChange[];
  phase: MessagePhase;
  selectable: boolean;
  disabled: boolean;
  selected: string[];
  onToggle: (name: string) => void;
}) {
  const id = useId();
  const approval = phase.partialApproval;
  if (!approval || !fields.length) return null;
  const statusFor = (name: string) => {
    if (!approval.approved) return null;
    if (!approval.approved.includes(name)) {
      return phase.reason === UNEXPECTED_CHANGES
        ? "Not approved or sent by FES AI"
        : "Not approved, left as is";
    }
    if (approval.confirmed?.includes(name)) return "Changed";
    if (phase.outcome === "failed" || phase.outcome === "cancelled" || phase.outcome === "expired") return "Approved, not run";
    if (!phase.outcome) return "Approved";
    return phase.reason === UNCONFIRMED_CHANGES || phase.reason === UNEXPECTED_CHANGES
      ? "Sent, not confirmed"
      : "Not confirmed";
  };
  return (
    <fieldset className="mt-3 min-w-0">
      <legend className="text-[13px]/[18px] font-medium">{selectable ? "Choose changes to approve" : "Requested changes"}</legend>
      <ul className="mt-1.5 min-w-0 divide-y divide-border rounded-lg border border-border">
        {fields.map(({ name, label, values }) => {
          const valueId = `${id}-${name}`;
          const status = statusFor(name);
          return (
            <li key={name} className="min-w-0 px-2.5 py-2 text-[13px]/[18px]">
              {selectable ? (
                <label className="flex min-w-0 cursor-pointer items-start gap-2 font-medium">
                  <input
                    type="checkbox"
                    aria-describedby={valueId}
                    disabled={disabled}
                    checked={selected.includes(name)}
                    onChange={() => onToggle(name)}
                    className="mt-0.5 size-4 shrink-0 cursor-pointer rounded accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
                  />
                  <span className="min-w-0">{label}</span>
                </label>
              ) : <p className="font-medium">{label}</p>}
              <div id={valueId} className={selectable ? "mt-0.5 min-w-0 pl-6" : "mt-0.5 min-w-0"}>
                {values.length === 1
                  ? <FieldContents field={values[0]!} parentName={label === values[0]!.label ? undefined : label} />
                  : <Fields fields={values} parentName={label} />}
              </div>
              {status ? <p className="mt-1 text-[12px]/[17px] text-muted-foreground">{status}</p> : null}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
