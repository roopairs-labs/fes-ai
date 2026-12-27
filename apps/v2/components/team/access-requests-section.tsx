"use client";

import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { OfflinePill } from "@/components/offline-pill";
import { SettingsHeader } from "@/components/settings/settings-rows";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { teamApi, type AccessRequestRow, type Placement } from "@/lib/team-api";
import { showToast } from "@/lib/toasts";
import { say } from "./failure-toasts";
import { InviteLinkResult } from "./invite-form";
import { AccessRequestsPanel } from "./team-parts";
import { WorkspacesWithoutOwner } from "./workspaces-without-owner";

/* Matches the server's per-page cap (membership/admin.ts). */
const WORKSPACE_PAGE_SIZE = 50;

/** Settings > Access requests: people who asked to join the beta, for our own
 *  staff to decide on. */
export function AccessRequestsSection() {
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
      <SettingsHeader
        title="Access requests"
        description="New people asking to join the beta. Approve as a new company (they become its owner) or add them to an existing workspace."
        status={<OfflinePill>Offline. Changes save when you&rsquo;re back.</OfflinePill>}
      />
      <div className="flex flex-col gap-8">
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
        <WorkspacesWithoutOwner />
        <SectionErrorBoundary label="Access requests" variant="inline">
          <WaitingRequests onDecide={decide} />
        </SectionErrorBoundary>
      </div>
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
