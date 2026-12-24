"use client";

import { useState } from "react";
import { useMutation, usePaginatedQuery_experimental } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { ServiceRequestStatus, TeamRole } from "@whirl/backend/convex/serviceRequests/validators";

import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { TeamPageFrame } from "@/components/team/team-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useServiceQuery } from "./use-service-query";
import { RequestDetail, RequestFilters, RequestsList } from "./requests-parts";
import { mergeLogPages, PAGE_SIZE, statusStreams, type StatusFilter } from "./log-pages";

type Scope = { workspaceId: Id<"workspaces">; expectedActorUserId: string };

export function RequestsView() {
  const access = useWorkspaceModules();
  return (
    <WorkspaceModulePage module="requests">
      {access.kind === "ready" && access.requests && (
        <RequestsPanel
          key={JSON.stringify([access.userId, access.workspaceId])}
          role={access.role}
          scope={{ workspaceId: access.workspaceId as Id<"workspaces">, expectedActorUserId: access.userId }}
        />
      )}
    </WorkspaceModulePage>
  );
}

function RequestsPanel({ scope, role }: { scope: Scope; role: TeamRole }) {
  const [filter, setFilter] = useState<StatusFilter>("open");
  const [openId, setOpenId] = useState<Id<"serviceRequests"> | null>(null);
  const [retry, setRetry] = useState(0);
  return (
    <TeamPageFrame
      title="Requests"
      description="Your team’s service log. Recording a request does not contact the Service Company."
    >
      <div className="flex flex-col gap-3">
        <RequestFilters filter={filter} onFilter={setFilter} />
        <LogResults
          key={`${filter}:${retry}`}
          scope={scope}
          filter={filter}
          onOpen={setOpenId}
          onRetry={() => setRetry((i) => i + 1)}
        />
      </div>
      {openId && <DetailDialog key={openId} id={openId} scope={scope} role={role} onClose={() => setOpenId(null)} />}
    </TeamPageFrame>
  );
}

function useStatusPage(scope: Scope, filter: ServiceRequestStatus | "all" | "skip") {
  return usePaginatedQuery_experimental({
    query: api.serviceRequests.requests.listPage,
    args: filter === "skip" ? "skip" : { ...scope, ...(filter === "all" ? {} : { status: filter }) },
    initialNumItems: PAGE_SIZE,
    throwOnError: false,
  });
}

function LogResults({
  scope,
  filter,
  onOpen,
  onRetry,
}: {
  scope: Scope;
  filter: StatusFilter;
  onOpen: (id: Id<"serviceRequests">) => void;
  onRetry: () => void;
}) {
  const [first, second, third, fourth] = statusStreams(filter);
  const main = useStatusPage(scope, first);
  const b = useStatusPage(scope, second ?? "skip");
  const c = useStatusPage(scope, third ?? "skip");
  const d = useStatusPage(scope, fourth ?? "skip");
  const log = mergeLogPages(filter === "open" ? [main, b, c, d] : [main]);
  if (log.kind === "loading") return <p role="status">Loading requests…</p>;
  if (log.kind === "error")
    return (
      <p role="alert">
        Couldn’t load requests.{" "}
        <button className="underline" onClick={onRetry}>
          Try again
        </button>
      </p>
    );
  return <RequestsList {...log} filter={filter} onOpen={onOpen} />;
}

function DetailDialog({
  scope,
  id,
  role,
  onClose,
}: {
  scope: Scope;
  id: Id<"serviceRequests">;
  role: TeamRole;
  onClose: () => void;
}) {
  const result = useServiceQuery(api.serviceRequests.requests.get, { ...scope, id });
  const updateStatus = useMutation(api.serviceRequests.requests.updateStatus);
  const row = result instanceof Error ? null : result;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="top-0 right-0 left-auto h-dvh w-full max-w-md translate-x-0 overflow-y-auto rounded-none p-5 data-open:zoom-in-100 data-closed:zoom-out-100">
        <div className="mb-3 flex items-center justify-between gap-3">
          <DialogTitle>{row?.equipment ?? "Service request"}</DialogTitle>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
        {result instanceof Error ? (
          <p role="alert">Couldn’t load this request. Close and reopen it to try again.</p>
        ) : row === undefined ? (
          <p role="status">Loading request…</p>
        ) : row === null ? (
          <p>This request is no longer available in your workspace.</p>
        ) : (
          <RequestDetail
            row={row}
            role={role}
            onUpdate={async (status, note, expectedRevision) => {
              await updateStatus({
                expectedActorUserId: scope.expectedActorUserId,
                expectedRevision,
                id,
                status,
                ...(note ? { note } : {}),
              });
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
