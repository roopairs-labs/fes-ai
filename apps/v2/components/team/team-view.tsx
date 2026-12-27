"use client";

import { useState } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { showToast } from "@/lib/toasts";
import { isTeamAdmin, teamErrorText, type TeamMemberRow } from "@/lib/team-access";
import { teamApi, type MemberListRow, type AccessRequestRow, type Placement } from "@/lib/team-api";
import { useTeamAccess } from "@/lib/team-context";
import { useOptionalQuery } from "@/lib/use-optional-query";
import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import {
  AccessRequestsPanel,
  InviteForm,
  InviteLinkResult,
  MembersTable,
  PendingInvites,
  TeamPageFrame,
} from "./team-parts";
import { YourSeat } from "./your-seat";

function toRow(row: MemberListRow): TeamMemberRow {
  return {
    membershipId: row.membershipId,
    userId: row.userId,
    email: row.email,
    name: row.name ?? null,
    role: row.role,
  };
}

/* Matches the server's per-page cap (membership/admin.ts). */
const WORKSPACE_PAGE_SIZE = 50;

function fail(err: unknown) {
  showToast(teamErrorText(err, "That didn't work. Try again."));
}

/** Says why it failed, then rejects so the control that asked can reset. */
function failAndRethrow(err: unknown): never {
  fail(err);
  throw err;
}

/** /team: the caller's own workspace, plus access requests for the
 *  platform admin. Every call is checked again on the server. */
export function TeamView() {
  const access = useTeamAccess();
  const member = access?.member ?? null;
  const platformAdmin = access?.platformAdmin === true;
  const admin = isTeamAdmin(member?.role);

  const members = useOptionalQuery(teamApi.listMembers, member ? {} : "skip", "team-members");
  const invites = useOptionalQuery(teamApi.listInvites, admin ? {} : "skip", "team-invites");
  const requests = useOptionalQuery(teamApi.listRequests, platformAdmin ? { status: "pending" } : "skip", "access-requests");

  const setRole = useMutation(teamApi.setRole);
  const removeMember = useMutation(teamApi.removeMember);
  const createInvite = useMutation(teamApi.createInvite);
  const revokeInvite = useMutation(teamApi.revokeInvite);
  const decideRequest = useMutation(teamApi.decideRequest);
  /* Approving someone who never signed in returns an invite link instead
     of seating them; the admin copies it to them (no email is sent). */
  const [approvedLink, setApprovedLink] = useState<{ email: string; url: string } | null>(null);

  const rows = (members ?? []).map(toRow);
  // Role rules need to know which row is the caller: the server flags it.
  const self = members?.find((row) => row.isYou);
  const actor = { userId: self?.userId ?? "", role: member?.role ?? "member" };

  return (
    <TeamPageFrame
      title={member ? member.workspaceName : "Team"}
      description="Your team's workspace: who's on it and what they can do."
    >
      {!member && !platformAdmin && (
        <p className="text-sm text-muted-foreground">You&apos;re not on a team yet.</p>
      )}
      {member && members === undefined && <p className="text-sm text-muted-foreground">Loading members</p>}
      {member && members && (
        <MembersTable
          members={rows}
          actor={actor}
          onSetRole={(row, role) => void setRole({ membershipId: row.membershipId as Id<"memberships">, role }).catch(fail)}
          onRemove={(row) =>
            removeMember({ membershipId: row.membershipId as Id<"memberships"> }).catch(failAndRethrow)
          }
        />
      )}
      {admin && <InviteForm onCreate={(args) => createInvite(args)} />}
      {admin && invites && (
        <PendingInvites invites={invites} onRevoke={(invite) => void revokeInvite({ inviteId: invite.inviteId }).catch(fail)} />
      )}
      {/* A platform admin who leaves is seated again on their next change
          (membership/guard.ts), so leaving would mean nothing for them. */}
      {member && self && !platformAdmin && (
        <YourSeat
          workspaceName={member.workspaceName}
          mode={access?.mode ?? "invite_only"}
          members={rows}
          actor={actor}
          onMakeOwner={(row) =>
            setRole({ membershipId: row.membershipId as Id<"memberships">, role: "owner" }).catch(failAndRethrow)
          }
          onLeave={() => removeMember({ membershipId: self.membershipId }).catch(failAndRethrow)}
        />
      )}
      {platformAdmin && approvedLink && (
        <section aria-label="Invite link for the approved request">
          <p className="mb-2 px-1 text-[13px] text-muted-foreground">
            {approvedLink.email} hasn&apos;t signed in yet. Send them this link to join:
          </p>
          <div className="rounded-lg border border-border">
            <InviteLinkResult url={approvedLink.url} />
          </div>
        </section>
      )}
      {platformAdmin && (
        /* The workspace pages subscribe inside; a failed page (a timeout, a
           stale cursor) shows Try again here, which remounts the panel and
           starts paging afresh, instead of taking the Team screen down. */
        <SectionErrorBoundary label="Access requests" variant="inline">
          <PlatformAccessRequests
            requests={requests ?? []}
            onDecide={(request, decision, placement) =>
            void decideRequest({ requestId: request.requestId, decision, ...(placement ? { placement } : {}) })
              .then((result) => {
                showToast(decision === "approve" ? `${request.email} approved` : `${request.email} denied`);
                setApprovedLink(result.inviteUrl ? { email: request.email, url: result.inviteUrl } : null);
              })
              .catch(fail)
          }
          />
        </SectionErrorBoundary>
      )}
    </TeamPageFrame>
  );
}

/** Access requests with the workspace picker's pages. Convex's
 *  usePaginatedQuery owns the paging: page ids, end cursors, splits. */
function PlatformAccessRequests({
  requests,
  onDecide,
}: {
  requests: AccessRequestRow[];
  onDecide: (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) => void;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    teamApi.listWorkspacesPage,
    {},
    { initialNumItems: WORKSPACE_PAGE_SIZE },
  );
  return (
    <AccessRequestsPanel
      requests={requests}
      workspaces={results}
      onLoadMoreWorkspaces={status === "CanLoadMore" ? () => loadMore(WORKSPACE_PAGE_SIZE) : undefined}
      onDecide={onDecide}
    />
  );
}
