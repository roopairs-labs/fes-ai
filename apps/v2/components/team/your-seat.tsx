"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import type { AccessMode, TeamMemberRow } from "@/lib/team-access";
import {
  LEAVE_BLOCK_COPY,
  leaveBlock,
  leaveWarning,
  ownerCandidates,
  type SeatActor,
} from "@/lib/workspace-seat";
import { SELECT } from "./team-parts";

/* The caller's own seat, under the Members table: an owner can make a
   teammate an owner too, and anyone can leave unless they are the last
   owner. Presentational; team-view.tsx wires it to Convex. */

export function YourSeat({
  workspaceName,
  mode,
  members,
  actor,
  onMakeOwner,
  onLeave,
}: {
  workspaceName: string;
  mode: AccessMode;
  members: TeamMemberRow[];
  actor: SeatActor;
  /** Both reject when the server refused, after the caller showed why. */
  onMakeOwner: (row: TeamMemberRow) => Promise<unknown>;
  onLeave: () => Promise<unknown>;
}) {
  const candidates = ownerCandidates(actor, members);
  const blocked = leaveBlock(actor, members);
  return (
    <section>
      <SettingsGroupHeader title="Your place in this workspace" />
      <SettingsCard>
        {candidates.length > 0 && <MakeOwnerRow candidates={candidates} onMakeOwner={onMakeOwner} />}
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

function MakeOwnerRow({
  candidates,
  onMakeOwner,
}: {
  candidates: TeamMemberRow[];
  onMakeOwner: (row: TeamMemberRow) => Promise<unknown>;
}) {
  const [membershipId, setMembershipId] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  /* Read from the live list, so someone who was removed or already became
     an owner while the page sat open can't be submitted. */
  const chosen = candidates.find((row) => row.membershipId === membershipId);
  // Their dialog closes with them, so it can't open again for the next pick.
  if (confirming && !chosen) setConfirming(false);

  const makeOwner = () => {
    // The dialog fades out after a click, so a second one can still land.
    if (!chosen || busy) return;
    setBusy(true);
    onMakeOwner(chosen)
      .then(() => setMembershipId(""))
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <>
      <SettingsRow
        title="Make someone an owner"
        description="Owners can change anything here, including other owners. You stay an owner too."
      >
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Person to make an owner"
            className={SELECT + " h-9 min-w-48 flex-1"}
            value={chosen ? membershipId : ""}
            disabled={busy}
            onChange={(event) => setMembershipId(event.target.value)}
          >
            <option value="" disabled>
              Choose a person
            </option>
            {candidates.map((row) => (
              <option key={row.membershipId} value={row.membershipId}>
                {row.name ? `${row.name} (${row.email})` : row.email}
              </option>
            ))}
          </select>
          <Button variant="outline" disabled={!chosen || busy} onClick={() => setConfirming(true)}>
            {busy ? "Saving…" : "Make owner"}
          </Button>
        </div>
      </SettingsRow>
      <ConfirmDialog
        open={confirming && chosen !== undefined}
        onOpenChange={setConfirming}
        title="Make them an owner?"
        message={
          chosen ? `${chosen.email} will be able to change or remove anyone in this workspace, including you.` : ""
        }
        confirmLabel="Make owner"
        onConfirm={makeOwner}
      />
    </>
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
