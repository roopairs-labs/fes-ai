"use client";

import { useMutation, useQuery } from "convex/react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { OfflinePill } from "@/components/offline-pill";
import { SettingsCard, SettingsGroupHeader, SettingsHeader } from "@/components/settings/settings-rows";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { isTeamAdmin, type AccessMode, type TeamRole } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { useTeamAccess } from "@/lib/team-context";
import { useOptionalQuery } from "@/lib/use-optional-query";
import { sayAndReject } from "./failure-toasts";
import { InvitedList } from "./invited-list";
import { InviteForm } from "./invite-form";
import { memberDisplayName } from "./member-access-model";
import { MembersList } from "./members-list";
import { PeopleSkeleton } from "./person-row";
import { OWNER_RULES } from "./team-parts";
import { YourSeat } from "./your-seat";

/** Settings > Members: who is in the caller's own workspace, their invites, and
 *  the way out. Each section reads its own data and fails on its own, with a
 *  way to try again. Every call is checked again on the server. */
export function MembersSection() {
  const access = useTeamAccess();
  const member = access?.member;
  if (!member) return null;
  const admin = isTeamAdmin(member.role);

  return (
    <>
      <SettingsHeader
        title="Members"
        description="Who's on your team, and what they can do."
        status={<OfflinePill>Offline. Changes save when you&rsquo;re back.</OfflinePill>}
      />
      <div className="flex flex-col gap-8">
        {admin && <NewInvite />}
        <section>
          <SettingsGroupHeader title={member.workspaceName} description={admin ? OWNER_RULES : undefined} />
          <SettingsCard>
            <SectionErrorBoundary label="Members" variant="inline">
              <Members role={member.role} />
            </SectionErrorBoundary>
            {admin && (
              <SectionErrorBoundary label="Invites" variant="inline">
                <Invites role={member.role} />
              </SectionErrorBoundary>
            )}
          </SettingsCard>
        </section>
        {/* A platform admin who leaves is seated again on their next change
            (membership/guard.ts), so leaving would mean nothing for them. */}
        {!access.platformAdmin && (
          <SectionErrorBoundary label="Your place in this workspace" variant="inline">
            <Seat role={member.role} workspaceName={member.workspaceName} mode={access.mode} />
          </SectionErrorBoundary>
        )}
      </div>
    </>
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

function Invites({ role }: { role: TeamRole }) {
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
      onCancel={({ inviteId }) => cancel({ inviteId }).catch(sayAndReject("Couldn't cancel that invite."))}
      getLink={({ inviteId }) => getLink(inviteId)}
    />
  );
}

function NewInvite() {
  const { inviteEmail } = useDeploymentFeatures();
  const invites = useOptionalQuery(teamApi.listInvites, {}, "invite form");
  const create = useMutation(teamApi.createInvite);
  const resend = useMutation(teamApi.resendInvite);
  const getLink = useInviteLink();
  return (
    <InviteForm
      emailOn={inviteEmail}
      openInvites={invites?.filter((invite) => invite.status === "valid").map((invite) => invite.inviteId)}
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
