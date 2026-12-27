"use client";

import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { OfflinePill } from "@/components/offline-pill";
import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { isTeamAdmin, teamErrorText, type AccessMode, type TeamRole } from "@/lib/team-access";
import { teamApi, type AccessRequestRow, type Placement } from "@/lib/team-api";
import { useTeamAccess } from "@/lib/team-context";
import { showToast } from "@/lib/toasts";
import { InvitedList } from "./invited-list";
import { InviteForm, InviteLinkResult } from "./invite-form";
import { memberDisplayName } from "./member-access-model";
import { MembersList } from "./members-list";
import { PeopleSkeleton } from "./person-row";
import { AccessRequestsPanel, OWNER_RULES, TeamPageFrame } from "./team-parts";
import { WorkspacesWithoutOwner } from "./workspaces-without-owner";
import { YourSeat } from "./your-seat";

/* Matches the server's per-page cap (membership/admin.ts). */
const WORKSPACE_PAGE_SIZE = 50;

/** Shows why a change failed. */
const say = (what: string) => (error: unknown) => {
  showToast(teamErrorText(error, `${what} Try again.`));
};

/** say, then rejects so the control that asked can reset. */
const sayAndReject = (what: string) => (error: unknown): never => {
  say(what)(error);
  throw error;
};

/** /team: the caller's own workspace, plus access requests for the platform
 *  admin. Each section reads its own data and fails on its own, with a way to
 *  try again. Every call is checked again on the server. */
export function TeamView() {
  const access = useTeamAccess();
  const member = access?.member ?? null;
  const platformAdmin = access?.platformAdmin === true;
  const admin = isTeamAdmin(member?.role);
  const [cancelled, setCancelled] = useState<Id<"invites"> | null>(null);

  return (
    <TeamPageFrame
      title={member ? member.workspaceName : "Team"}
      description="Your team's workspace: who's on it and what they can do."
      status={<OfflinePill>Offline. Changes save when you&rsquo;re back.</OfflinePill>}
    >
      {!member && !platformAdmin && (
        <p className="text-sm text-muted-foreground">You&apos;re not on a team yet.</p>
      )}
      {admin && <NewInvite cancelled={cancelled} />}
      {member && (
        <section>
          <SettingsGroupHeader title="Members" description={admin ? OWNER_RULES : "The people on your team."} />
          <SettingsCard>
            <SectionErrorBoundary label="Members" variant="inline">
              <Members role={member.role} />
            </SectionErrorBoundary>
            {admin && (
              <SectionErrorBoundary label="Invites" variant="inline">
                <Invites role={member.role} onCancelled={setCancelled} />
              </SectionErrorBoundary>
            )}
          </SettingsCard>
        </section>
      )}
      {/* A platform admin who leaves is seated again on their next change
          (membership/guard.ts), so leaving would mean nothing for them. */}
      {member && !platformAdmin && (
        <SectionErrorBoundary label="Your place in this workspace" variant="inline">
          <Seat role={member.role} workspaceName={member.workspaceName} mode={access?.mode ?? "invite_only"} />
        </SectionErrorBoundary>
      )}
      {platformAdmin && <WorkspacesWithoutOwner />}
      {platformAdmin && <AccessRequests />}
    </TeamPageFrame>
  );
}

/** Who is on the team, and which of them is the caller. */
function useRoster(role: TeamRole) {
  const members = useQuery(teamApi.listMembers, {});
  // Role rules need to know which row is the caller: the server flags it.
  const self = members?.find((row) => row.isYou);
  return members && { members, self, actor: { userId: self?.userId ?? "", role } };
}

function Members({ role }: { role: TeamRole }) {
  const roster = useRoster(role);
  const setRole = useMutation(teamApi.setRole);
  const removeMember = useMutation(teamApi.removeMember);
  if (!roster) return <PeopleSkeleton label="Loading members" />;
  return (
    <MembersList
      members={roster.members}
      actor={roster.actor}
      onSetRole={(row, next) =>
        setRole({ membershipId: row.membershipId as Id<"memberships">, role: next }).catch(
          sayAndReject(
            next === "owner" ? `Couldn't make ${memberDisplayName(row)} an owner.` : "Couldn't change that role.",
          ),
        )
      }
      onRemove={(row) =>
        removeMember({ membershipId: row.membershipId as Id<"memberships"> }).catch(
          sayAndReject(`Couldn't remove ${memberDisplayName(row)}.`),
        )
      }
    />
  );
}

/** Makes a link for an open invite. The list and the form both offer one. */
function useInviteLink() {
  const copyLink = useMutation(teamApi.copyInviteLink);
  return async (inviteId: Id<"invites">) =>
    (await copyLink({ inviteId }).catch(sayAndReject("Couldn't copy the link."))).inviteUrl;
}

function Invites({ role, onCancelled }: { role: TeamRole; onCancelled: (inviteId: Id<"invites">) => void }) {
  const invites = useQuery(teamApi.listInvites, {});
  const { inviteEmail } = useDeploymentFeatures();
  const setRole = useMutation(teamApi.setInviteRole);
  const resend = useMutation(teamApi.resendInvite);
  const cancel = useMutation(teamApi.revokeInvite);
  const getLink = useInviteLink();
  if (!invites?.length) return null;
  return (
    <InvitedList
      invites={invites}
      role={role}
      emailOn={inviteEmail}
      onSetRole={({ inviteId }, next) =>
        setRole({ inviteId, role: next }).catch(sayAndReject("Couldn't change that role."))
      }
      onResend={({ inviteId }) => resend({ inviteId }).catch(sayAndReject("Couldn't send that invite again."))}
      onCancel={({ inviteId }) =>
        cancel({ inviteId }).then(() => onCancelled(inviteId), sayAndReject("Couldn't cancel that invite."))
      }
      getLink={({ inviteId }) => getLink(inviteId)}
    />
  );
}

function NewInvite({ cancelled }: { cancelled: Id<"invites"> | null }) {
  const { inviteEmail } = useDeploymentFeatures();
  const create = useMutation(teamApi.createInvite);
  const resend = useMutation(teamApi.resendInvite);
  const getLink = useInviteLink();
  return (
    <InviteForm
      emailOn={inviteEmail}
      cancelled={cancelled}
      onCreate={create}
      onResend={(inviteId) => resend({ inviteId })}
      getLink={getLink}
    />
  );
}

function Seat({ role, workspaceName, mode }: { role: TeamRole; workspaceName: string; mode: AccessMode }) {
  const roster = useRoster(role);
  const removeMember = useMutation(teamApi.removeMember);
  const self = roster?.self;
  if (!roster || !self) return null;
  return (
    <YourSeat
      workspaceName={workspaceName}
      mode={mode}
      members={roster.members}
      actor={roster.actor}
      onLeave={() => removeMember({ membershipId: self.membershipId }).catch(sayAndReject("Couldn't leave."))}
    />
  );
}

/** Access requests, for the platform admin. */
function AccessRequests() {
  const { inviteEmail } = useDeploymentFeatures();
  const decideRequest = useMutation(teamApi.decideRequest);
  /* Approving someone who never signed in invites them instead of seating
     them. Kept out here, so a list that fails can't take the link with it. */
  const [invited, setInvited] = useState<{ email: string; url: string } | null>(null);

  const decide = (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) =>
    void decideRequest({ requestId: request.requestId, decision, ...(placement ? { placement } : {}) })
      .then((result) => {
        showToast(decision === "approve" ? `${request.email} approved` : `${request.email} denied`);
        setInvited(result.inviteUrl ? { email: request.email, url: result.inviteUrl } : null);
      })
      .catch(say(decision === "approve" ? "Couldn't approve that request." : "Couldn't deny that request."));

  return (
    <>
      {invited && (
        <section aria-label="Invite link for the approved request">
          <p className="mb-2 px-1 text-[13px] text-muted-foreground">
            {invited.email} hasn&apos;t signed in yet.{" "}
            {inviteEmail
              ? "We're emailing them an invite. If it doesn't arrive, send them this link:"
              : "Send them this link to join:"}
          </p>
          <div className="rounded-lg border border-border">
            <InviteLinkResult url={invited.url} />
          </div>
        </section>
      )}
      <SectionErrorBoundary label="Access requests" variant="inline">
        <WaitingRequests onDecide={decide} />
      </SectionErrorBoundary>
    </>
  );
}

/** The waiting requests with the workspace picker's pages. Convex's
 *  usePaginatedQuery owns the paging: page ids, end cursors, splits. */
function WaitingRequests({
  onDecide,
}: {
  onDecide: (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) => void;
}) {
  const requests = useQuery(teamApi.listRequests, { status: "pending" });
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
