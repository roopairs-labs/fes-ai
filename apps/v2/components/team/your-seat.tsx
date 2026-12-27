"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import type { AccessMode, TeamMemberRow } from "@/lib/team-access";
import { HAND_OVER_FIRST, leaveWarning, mustHandOver, ONLY_ONE_HERE, type SeatActor } from "@/lib/workspace-seat";

/* The caller's own seat, under the list of members: anyone can leave, except
   the only owner of a team. Presentational; members-section.tsx wires it to
   Convex. */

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
  const alone = members.length === 1;
  const warning = leaveWarning(mode, alone);
  const blocked = mustHandOver(actor, members);
  return (
    <section>
      <SettingsGroupHeader title="Your place in this workspace" />
      <SettingsCard>
        <LeaveRow
          workspaceName={workspaceName}
          note={blocked ? HAND_OVER_FIRST : alone ? ONLY_ONE_HERE : warning}
          warning={warning}
          blocked={blocked}
          onLeave={onLeave}
        />
      </SettingsCard>
    </section>
  );
}

function LeaveRow({
  workspaceName,
  note,
  warning,
  blocked,
  onLeave,
}: {
  workspaceName: string;
  note: string;
  /** Everything leaving costs, for the confirmation. */
  warning: string;
  blocked: boolean;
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
        description={note}
        control={
          <Button variant="ghost" disabled={blocked || leaving} onClick={() => setConfirming(true)}>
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
