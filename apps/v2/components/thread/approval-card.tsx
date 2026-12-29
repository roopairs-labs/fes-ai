"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import {
  IconAlertTriangleFilled,
  IconCircleCheckFilled,
  IconCircleXFilled,
  IconHandStop,
} from "@tabler/icons-react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { approvalRequest } from "@/lib/approval-request";
import { errorText } from "@/lib/integrations-data";
import type { MessagePhase } from "@/lib/messages";
import { showToast } from "@/lib/toasts";
import { ApprovalChangeFields } from "./approval-change-fields";
import { ApprovalDetails, HiddenCharactersNote } from "./approval-details";
import { AppsOwnWords, Fields, Reaches, RequestedActions } from "./approval-request";

/* An agent, or FES AI in a plain chat, asking to take an action
   (convex/agentApprovals.ts). Nothing has happened yet when this card
   shows: the server holds the call until you approve this exact one. The
   card says in plain words what the call would do and on whose account, with
   who gets it and what it says. "Show details" repeats the call as JSON.
   Who gets it is also next to the buttons: in a tall
   card on a small phone, the top is above the screen. Approving continues
   the chat so the call can run (after the current reply, if one is still
   being written); denying closes the card, nothing is sent, and the next
   reply is told you said no. Once decided, the card shows what became of
   the call: it ran, it failed, or it was cancelled or expired, with why it
   didn't run and what to do. When nobody can tell whether it ran, it says
   that. */

type Status = {
  icon: "check" | "x";
  text: string;
  /** Why it didn't run, and what to do about it. */
  next?: string;
};

function StatusLine({ icon, text, next }: Status) {
  return (
    <>
      <p className="mt-2.5 flex min-w-0 items-center gap-1.5 text-[12.5px]/4 font-medium text-muted-foreground">
        {icon === "check" ? (
          <IconCircleCheckFilled size={14} className="shrink-0 text-foreground" />
        ) : (
          <IconCircleXFilled size={14} className="shrink-0" />
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </p>
      {next ? (
        <p className="mt-1 min-w-0 pl-5 text-[12.5px]/[17px] text-muted-foreground [overflow-wrap:anywhere]">
          {next}
        </p>
      ) : null}
    </>
  );
}

function statusFor(phase: MessagePhase): Status | null {
  const partial = phase.partialApproval;
  const approved = partial?.approved?.length;
  const summary = partial && approved && phase.decision === "approved"
    ? `You approved ${approved} of ${partial.fields.length} ${partial.fields.length === 1 ? "change" : "changes"}`
    : undefined;
  switch (phase.outcome) {
    case "executed":
      return { icon: "check", text: summary ?? "You approved this. It ran." };
    case "failed":
      if (summary) return { icon: "x", text: summary, next: phase.reason ?? "The app did not confirm the changes." };
      // Cards saved before Dec 28, 2026 have no reason, and that call may have
      // done something.
      return phase.reason
        ? { icon: "x", text: "You approved this, but it didn't run.", next: phase.reason }
        : { icon: "x", text: "You approved this, but it failed." };
    case "cancelled":
      return summary
        ? { icon: "x", text: summary, next: ["Cancelled. Nothing was sent.", phase.reason].filter(Boolean).join(" ") }
        : { icon: "x", text: "Cancelled. Nothing was sent.", next: phase.reason };
    case "expired":
      return {
        icon: "x",
        text: summary ?? "Expired. Nothing was sent.",
        next: `${summary ? "Expired. Nothing was sent. " : ""}Ask again if you still want it.`,
      };
    case "unknown":
      if (phase.answeredError) {
        const app = phase.server ?? "The app";
        const said = `${app} answered with an error.`;
        const why = [summary && said, phase.reason !== said && phase.reason, `Check ${app} before you try again, in case part of it went through.`];
        return { icon: "x", text: summary ?? said, next: why.filter(Boolean).join(" ") };
      }
      // Unknown has several causes (a timeout, a provider error, a stop, or
      // access ending), so the copy names none of them. What the app itself
      // said goes below it.
      return {
        icon: "x",
        text: summary ?? "The request was sent, but we couldn't confirm the result. Check the connected app before trying again.",
        next: phase.reason ?? (summary ? "We couldn’t confirm the result. Check the connected app before trying again." : undefined),
      };
  }
  if (phase.decision === "approved") {
    return { icon: "check", text: summary ?? "You approved this." };
  }
  if (phase.decision === "denied") {
    return { icon: "x", text: "You denied this. Nothing was sent." };
  }
  return null;
}

/** How many actions the button covers: in a tall card, the list of them can be
 *  above the screen. */
function approveLabel(actions: number): string {
  if (actions < 2) return "Approve";
  return actions === 2 ? "Approve both" : `Approve all ${actions}`;
}

const readTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", dateStyle: "medium", timeStyle: "short",
});

export function ApprovalCardView({
  phase,
  busy = null,
  generating = false,
  onDecide,
}: {
  phase: MessagePhase;
  /** The answer being sent, if one is. */
  busy?: "approved" | "denied" | null;
  /** A reply is still being written; an approval runs once it finishes. */
  generating?: boolean;
  onDecide?: (decision: "approved" | "denied", approvedFields?: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const status = statusFor(phase);
  const request = approvalRequest(phase);
  const app = phase.server ?? "a connected app";
  const fields = phase.partialApproval?.fields;
  const selectable = !status && (fields?.length ?? 0) > 1;
  const selection = fields?.length === 1 ? fields : fields?.filter((name) => selected.includes(name));
  const label = fields
    ? selectable && selection?.length
      ? `Approve ${selection.length} ${selection.length === 1 ? "change" : "changes"}`
      : "Approve"
    : approveLabel(request.actions.length);
  // Long tool names, server labels and arguments must wrap, never widen the
  // card past a phone screen: every block is min-w-0 and wraps anywhere.
  return (
    <div className="mb-2 w-full min-w-0 max-w-md [overflow-wrap:anywhere] rounded-[20px] bg-well px-4 py-3 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
      <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]/4 font-medium text-muted-foreground">
        <IconHandStop size={14} stroke={2} className="shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {phase.actions && phase.actions.length > 0
            ? `${phase.agentName ?? "FES AI"} wants to:`
            : phase.agentName
              ? `${phase.agentName} wants to take an action`
              : "Approval needed"}
        </span>
      </div>
      <RequestedActions actions={request.actions} account={phase.account === app ? undefined : phase.account} />
      {request.changeFields ? (
        <ApprovalChangeFields
          fields={request.changeFields}
          phase={phase}
          selectable={selectable}
          disabled={busy !== null}
          selected={selected}
          onToggle={(name) => setSelected((previous) =>
            previous.includes(name) ? previous.filter((field) => field !== name) : [...previous, name])}
        />
      ) : null}
      {request.batchFields.length ? (
        <div className="mt-2 min-w-0">
          <p className="text-[13px]/[18px] font-medium">Fields sent with these actions</p>
          <Fields fields={request.batchFields} />
        </div>
      ) : null}
      {request.readAt !== undefined ? (
        <p className="mt-2 text-[11.5px] text-muted-foreground">
          Values from your approved read on{" "}
          <time dateTime={new Date(request.readAt).toISOString()}>{readTime.format(request.readAt)} UTC</time>.
        </p>
      ) : null}
      {phase.appSays ? <AppsOwnWords app={app} says={phase.appSays} /> : null}
      {request.code ? <HiddenCharactersNote code={request.code} /> : null}
      <ApprovalDetails phase={phase} explainCodes={!request.code} />
      {/* Always here, so a screen reader hears the answer when it lands. */}
      <div role="status">{status ? <StatusLine {...status} /> : null}</div>
      {!status && request.reaches.length > 0 ? <Reaches people={request.reaches} /> : null}
      {!status && phase.repeat ? (
        <p className="mt-2.5 flex min-w-0 items-start gap-1.5 text-[12px]/4 font-medium text-amber-700 dark:text-amber-300">
          <IconAlertTriangleFilled size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            You already approved this same action in this chat. Approving it again may run it twice.
          </span>
        </p>
      ) : null}
      {!status && request.outsideName ? (
        <p className="mt-2.5 min-w-0 text-[12px]/4 text-muted-foreground [overflow-wrap:anywhere]">
          {request.outsideName} is {app}&apos;s own name for this. We can&apos;t check what it does.
        </p>
      ) : null}
      {status ? null : (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          <Button
            size="sm"
            aria-label={label}
            disabled={busy !== null || Boolean(fields && (!selection?.length || fields.length !== request.changeFields?.length))}
            onClick={() => onDecide?.("approved", selection)}
          >
            {busy === "approved" ? <Spinner /> : label}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Deny"
            disabled={busy !== null}
            onClick={() => onDecide?.("denied")}
          >
            {busy === "denied" ? <Spinner /> : "Deny"}
          </Button>
          <span className="min-w-0 text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]">
            {generating
              ? "Runs after the current reply finishes."
              : "Nothing happens until you approve."}
          </span>
        </div>
      )}
    </div>
  );
}

export function ApprovalCard({
  phase,
  generating = false,
}: {
  phase: MessagePhase;
  generating?: boolean;
}) {
  const decide = useMutation(api.agentApprovals.decideApproval);
  const approveFields = useMutation(api.agentFieldApprovals.approveFields);
  const [busy, setBusy] = useState<"approved" | "denied" | null>(null);
  if (!phase.tool) return null;
  return (
    <ApprovalCardView
      key={phase.approvalId}
      phase={phase}
      busy={busy}
      generating={generating}
      onDecide={(decision, approvedFields) => {
        if (!phase.approvalId || busy) return;
        setBusy(decision);
        const approvalId = phase.approvalId as Id<"agentApprovals">;
        const answer = decision === "approved" && approvedFields
          ? approveFields({ approvalId, decision, approvedFields })
          : decide({ approvalId, decision });
        answer
          .catch((error: unknown) =>
            showToast(errorText(error, "Couldn't record that. Try again.")),
          )
          .finally(() => setBusy(null));
      }}
    />
  );
}
