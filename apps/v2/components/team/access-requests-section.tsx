"use client";

import { useMutation, usePaginatedQuery, useQuery } from "convex/react";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { OfflinePill } from "@/components/offline-pill";
import { SettingsHeader } from "@/components/settings/settings-rows";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { teamApi, type AccessRequestRow, type Placement } from "@/lib/team-api";
import { showToast } from "@/lib/toasts";
import { ApprovedList } from "./approved-list";
import { say, sayAndReject } from "./failure-toasts";
import { AccessRequestsPanel } from "./team-parts";
import { WorkspacesWithoutOwner } from "./workspaces-without-owner";

/* Matches the server's per-page cap (membership/admin.ts). */
const WORKSPACE_PAGE_SIZE = 50;

/** Settings > Access requests: people who asked to join the beta, for our own
 *  staff to decide on. Approving one sends an invite, and the person moves to
 *  the list below until they join. */
export function AccessRequestsSection() {
  const decideRequest = useMutation(teamApi.decideRequest);

  const decide = (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) =>
    void decideRequest({ requestId: request.requestId, decision, ...(placement ? { placement } : {}) })
      .then(() => showToast(decision === "approve" ? `${request.email} approved` : `${request.email} denied`))
      .catch(say(decision === "approve" ? "Couldn't approve that request." : "Couldn't deny that request."));

  return (
    <>
      <SettingsHeader
        title="Access requests"
        description="New people asking to join the beta. Approve as a new company (they become its owner) or add them to an existing workspace."
        status={<OfflinePill>Offline. Changes save when you&rsquo;re back.</OfflinePill>}
      />
      <div className="flex flex-col gap-8">
        <SectionErrorBoundary label="Access requests" variant="inline">
          <WaitingRequests onDecide={decide} />
        </SectionErrorBoundary>
        <SectionErrorBoundary label="Approved people" variant="inline">
          <Approved />
        </SectionErrorBoundary>
        <WorkspacesWithoutOwner />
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

function Approved() {
  const people = useQuery(teamApi.listApproved, {});
  const { inviteEmail } = useDeploymentFeatures();
  const resend = useMutation(teamApi.resendApproval);
  const cancel = useMutation(teamApi.cancelApproval);
  const copyLink = useMutation(teamApi.copyApprovalLink);
  if (!people?.length) return null;
  return (
    <ApprovedList
      people={people}
      emailOn={inviteEmail}
      onResend={({ requestId }) => resend({ requestId }).catch(sayAndReject("Couldn't send that invite again."))}
      onCancel={({ requestId }) => cancel({ requestId }).catch(sayAndReject("Couldn't cancel that invite."))}
      getLink={async ({ requestId }) =>
        (await copyLink({ requestId }).catch(sayAndReject("Couldn't copy the link."))).inviteUrl
      }
    />
  );
}
