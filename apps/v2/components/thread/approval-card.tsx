"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import {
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

/* An agent asking to take an action (convex/agentApprovals.ts). Nothing has
   happened yet when this card shows: the server holds the call until you
   approve this exact one. Approving continues the chat so the agent can run
   it; denying closes the card and nothing is sent. */

/** Pretty-print the call's arguments, falling back to the raw text. */
function formatArguments(raw: string | undefined): string | null {
  if (!raw || raw === "{}") return null;
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function ApprovalCardView({
  phase,
  busy = false,
  onDecide,
}: {
  phase: MessagePhase;
  busy?: boolean;
  onDecide?: (decision: "approved" | "denied") => void;
}) {
  const args = formatArguments(phase.arguments);
  const decided = phase.decision;
  return (
    <div className="mb-2 w-full max-w-md rounded-[20px] bg-well px-4 py-3 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
      <div className="flex items-center gap-1.5 text-[12.5px]/4 font-medium text-muted-foreground">
        <IconHandStop size={14} stroke={2} />
        {phase.agentName ? `${phase.agentName} wants to take an action` : "Approval needed"}
      </div>
      <p className="mt-2 text-sm text-foreground">
        Run <span className="font-medium">{phase.tool}</span>
        {phase.server ? (
          <>
            {" "}on <span className="font-medium">{phase.server}</span>
          </>
        ) : null}
        ?
      </p>
      {args && (
        <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-background/60 px-3 py-2 font-mono text-[12px]/5 whitespace-pre-wrap text-muted-foreground">
          {args}
        </pre>
      )}
      {decided ? (
        <p className="mt-2.5 flex items-center gap-1.5 text-[12.5px]/4 font-medium text-muted-foreground">
          {decided === "approved" ? (
            <>
              <IconCircleCheckFilled size={14} className="text-foreground" />
              You approved this.
            </>
          ) : (
            <>
              <IconCircleXFilled size={14} />
              You denied this. Nothing was sent.
            </>
          )}
        </p>
      ) : (
        <div className="mt-3 flex items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => onDecide?.("approved")}>
            {busy ? <Spinner /> : "Approve"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onDecide?.("denied")}
          >
            Deny
          </Button>
          <span className="text-[11.5px] text-muted-foreground">
            Nothing happens until you approve.
          </span>
        </div>
      )}
    </div>
  );
}

export function ApprovalCard({ phase }: { phase: MessagePhase }) {
  const decide = useMutation(api.agentApprovals.decideApproval);
  const [busy, setBusy] = useState(false);
  if (!phase.tool) return null;
  return (
    <ApprovalCardView
      phase={phase}
      busy={busy}
      onDecide={(decision) => {
        if (!phase.approvalId || busy) return;
        setBusy(true);
        decide({
          approvalId: phase.approvalId as Id<"agentApprovals">,
          decision,
        })
          .catch((error: unknown) =>
            showToast(errorText(error, "Couldn't record that. Try again.")),
          )
          .finally(() => setBusy(false));
      }}
    />
  );
}
