"use client";

import { usePaginatedQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { SettingsCard, SettingsHeader } from "@/components/settings/settings-rows";
import { PeopleSkeleton } from "@/components/team/person-row";
import { Button } from "@/components/ui/button";
import { isTeamAdmin } from "@/lib/team-access";
import { useTeamMember } from "@/lib/team-context";
import { ChangeLine, type Change } from "./change-line";

const PAGE_SIZE = 50;

/** Settings > Audit log: who changed what in the workspace, for its owners and
 *  admins. The server checks that again. */
export function AuditLogSection() {
  return (
    <>
      <SettingsHeader
        title="Audit log"
        description="Who changed what in your workspace, newest first. Changes before December 27, 2026 aren't listed."
      />
      <SectionErrorBoundary label="The audit log" variant="inline">
        <Changes />
      </SectionErrorBoundary>
    </>
  );
}

function Changes() {
  /* An admin can become a member while the page is open. It's still on screen
     for a moment then, and must not ask for what they may no longer see. */
  const admin = isTeamAdmin(useTeamMember()?.role);
  const { results, status, loadMore } = usePaginatedQuery(
    api.workspaceEvents.log.list,
    admin ? {} : "skip",
    { initialNumItems: PAGE_SIZE },
  );
  if (status === "LoadingFirstPage") {
    return (
      <SettingsCard>
        <PeopleSkeleton label="Loading the audit log" />
      </SettingsCard>
    );
  }
  return (
    <ChangesList
      changes={results}
      loadingMore={status === "LoadingMore"}
      onLoadMore={status === "Exhausted" ? undefined : () => loadMore(PAGE_SIZE)}
    />
  );
}

export function ChangesList({
  changes,
  loadingMore,
  onLoadMore,
}: {
  changes: readonly Change[];
  loadingMore: boolean;
  /** Left out once every change is on the page. */
  onLoadMore?: () => void;
}) {
  if (changes.length === 0) {
    return (
      <p className="rounded-lg border border-border p-6 text-center text-sm text-muted-foreground">
        No changes yet. New people, role changes and invites will show up here.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <SettingsCard>
        <ul className="divide-y divide-border">
          {changes.map((change) => (
            <ChangeLine key={change.id} change={change} />
          ))}
        </ul>
      </SettingsCard>
      {onLoadMore && (
        <Button variant="outline" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? "Loading more…" : "Load more"}
        </Button>
      )}
    </div>
  );
}
