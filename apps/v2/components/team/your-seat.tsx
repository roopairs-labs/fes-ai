"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import type { AccessMode, TeamMemberRow } from "@/lib/team-access";
import { LEAVE_BLOCK_COPY, leaveBlock, leaveWarning, type SeatActor } from "@/lib/workspace-seat";

/* The caller's own seat, under the Team list: anyone can leave unless they
   are the last owner. Presentational; team-view.tsx wires it to Convex. */

export function YourSeat({
  workspaceName,
  mode,
  members,
  actor,
  onLeave,
}: {
  workspaceName: string;
  mode: AccessMode;
  members: TeamMemberRow[];
  actor: SeatActor;
  /** Rejects when the server refused, after the caller showed why. */
  onLeave: () => Promise<unknown>;
}) {
  const blocked = leaveBlock(actor, members);
  return (
    <section>
      <SettingsGroupHeader title="Your place in this workspace" />
      <SettingsCard>
        <LeaveRow
          workspaceName={workspaceName}
          warning={leaveWarning(mode)}
          blockedReason={blocked && LEAVE_BLOCK_COPY[blocked]}
          onLeave={onLeave}
        />
      </SettingsCard>
    </section>
  );
}

function LeaveRow({
  workspaceName,
  warning,
  blockedReason,
  onLeave,
}: {
  workspaceName: string;
  warning: string;
  blockedReason: string | null;
  onLeave: () => Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    // Success leaves it set: this screen goes away with the seat.
    onLeave().catch(() => setLeaving(false));
  };

  return (
    <>
      <SettingsRow
        title="Leave workspace"
        description={blockedReason ?? warning}
        control={
          <Button variant="ghost" disabled={blockedReason !== null || leaving} onClick={() => setConfirming(true)}>
            {leaving ? "Leaving…" : "Leave"}
          </Button>
        }
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Leave ${workspaceName}?`}
        message={warning}
        confirmLabel="Leave"
        destructive
        onConfirm={leave}
      />
    </>
  );
}
