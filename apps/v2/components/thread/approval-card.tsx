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
import { errorText } from "@/lib/integrations-data";
import type { MessagePhase } from "@/lib/messages";
import { showToast } from "@/lib/toasts";

/* An agent, or FES AI in a plain chat, asking to take an action
   (convex/agentApprovals.ts). Nothing has happened yet when this card
   shows: the server holds the call until you approve this exact one. The
   card says what the call would do in plain words ("FES AI wants to: Send
   email with Gmail"), with the exact call underneath. Approving continues
   the chat so the call can run (after the current reply, if one is still
   being written); denying closes the card, nothing is sent, and the next
   reply is told you said no. Once decided, the card shows what became of
   the call: it ran, it failed, or it was cancelled or expired, with why it
   didn't run and what to do. */

/** Pretty-print the call's arguments, falling back to the raw text. */
function formatArguments(raw: string | undefined): string | null {
  if (!raw || raw === "{}") return null;
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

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
  switch (phase.outcome) {
    case "executed":
      return { icon: "check", text: "You approved this. It ran." };
    case "failed":
      return { icon: "x", text: "You approved this, but it failed." };
    case "cancelled":
      return { icon: "x", text: "Cancelled. Nothing was sent.", next: phase.reason };
    case "expired":
      return {
        icon: "x",
        text: "Expired. Nothing was sent.",
        next: "Ask again if you still want it.",
      };
    case "unknown":
      // Unknown has several causes (a timeout, a provider error, a stop, or
      // access ending), so the copy names none of them.
      return {
        icon: "x",
        text: "The request was sent, but we couldn't confirm the result. Check the connected app before trying again.",
      };
  }
  if (phase.decision === "approved") {
    return { icon: "check", text: "You approved this." };
  }
  if (phase.decision === "denied") {
    return { icon: "x", text: "You denied this. Nothing was sent." };
  }
  return null;
}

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
  onDecide?: (decision: "approved" | "denied") => void;
}) {
  const args = formatArguments(phase.arguments);
  const status = statusFor(phase);
  const actions = phase.actions ?? [];
  // Long tool names, server labels and arguments must wrap, never widen the
  // card past a phone screen: every block is min-w-0 and wraps anywhere.
  return (
    <div className="mb-2 w-full min-w-0 max-w-md [overflow-wrap:anywhere] rounded-[20px] bg-well px-4 py-3 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
      <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]/4 font-medium text-muted-foreground">
        <IconHandStop size={14} stroke={2} className="shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {actions.length > 0
            ? `${phase.agentName ?? "FES AI"} wants to:`
            : phase.agentName
              ? `${phase.agentName} wants to take an action`
              : "Approval needed"}
        </span>
      </div>
      {actions.length > 0 ? (
        <ul className="mt-2 min-w-0 space-y-0.5 text-sm text-foreground">
          {actions.map((line, index) => (
            <li key={index} className="min-w-0 font-medium [overflow-wrap:anywhere]">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      <p
        className={
          actions.length > 0
            ? "mt-2 min-w-0 text-[12px]/4 text-muted-foreground [overflow-wrap:anywhere]"
            : "mt-2 min-w-0 text-sm text-foreground [overflow-wrap:anywhere]"
        }
      >
        Run <span className="font-medium">{phase.tool}</span>
        {phase.server ? (
          <>
            {" "}on <span className="font-medium">{phase.server}</span>
          </>
        ) : null}
        ?
      </p>
      {args && (
        <pre className="mt-2 max-h-72 min-w-0 max-w-full overflow-auto rounded-lg bg-background/60 px-3 py-2 font-mono text-[12px]/5 whitespace-pre-wrap break-all text-muted-foreground">
          {args}
        </pre>
      )}
      {/* Always here, so a screen reader hears the answer when it lands. */}
      <div role="status">{status ? <StatusLine {...status} /> : null}</div>
      {!status && phase.repeat ? (
        <p className="mt-2.5 flex min-w-0 items-start gap-1.5 text-[12px]/4 font-medium text-amber-700 dark:text-amber-300">
          <IconAlertTriangleFilled size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            You already approved this same action in this chat. Approving it again may run it twice.
          </span>
        </p>
      ) : null}
      {status ? null : (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy !== null} onClick={() => onDecide?.("approved")}>
            {busy === "approved" ? <Spinner /> : "Approve"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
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
  const [busy, setBusy] = useState<"approved" | "denied" | null>(null);
  if (!phase.tool) return null;
  return (
    <ApprovalCardView
      phase={phase}
      busy={busy}
      generating={generating}
      onDecide={(decision) => {
        if (!phase.approvalId || busy) return;
        setBusy(decision);
        decide({
          approvalId: phase.approvalId as Id<"agentApprovals">,
          decision,
        })
          .catch((error: unknown) =>
            showToast(errorText(error, "Couldn't record that. Try again.")),
          )
          .finally(() => setBusy(null));
      }}
    />
  );
}
