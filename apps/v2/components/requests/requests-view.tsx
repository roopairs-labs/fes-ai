"use client";

import { useRef, useState } from "react";
import { IconClipboardListFilled } from "@tabler/icons-react";
import { useMutation, usePaginatedQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { ServiceRequestStatus, TeamRole } from "@whirl/backend/convex/serviceRequests/validators";

import { EmptyPage } from "@/components/empty-page";
import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { TeamPageFrame } from "@/components/team/team-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { setComposerDraft } from "@/lib/composer-draft";
import { useView } from "@/lib/view";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useServiceQuery } from "./use-service-query";
import { RequestDetail, RequestFilters, RequestsList } from "./requests-parts";
import { mergeLogPages, PAGE_SIZE, statusStreams, type LogStream, type StatusFilter } from "./log-pages";

type Scope = { workspaceId: Id<"workspaces">; expectedActorUserId: string };

const NEWEST = { numItems: 1, cursor: null };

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
  const newest = useServiceQuery(api.serviceRequests.requests.listPage, { ...scope, paginationOpts: NEWEST });
  const none = !!newest && !(newest instanceof Error) && newest.isDone && newest.page.length === 0;
  return (
    <TeamPageFrame
      title="Service requests"
      description="Your team’s service log. Recording a request does not contact the Service Company."
    >
      {none ? (
        <NoRequestsYet />
      ) : (
        <div className="flex flex-col gap-3">
          {newest && <RequestFilters filter={filter} onFilter={setFilter} />}
          <SectionErrorBoundary label="Service requests" variant="inline" resetKey={filter}>
            <LogResults key={filter} scope={scope} filter={filter} onOpen={setOpenId} />
          </SectionErrorBoundary>
        </div>
      )}
      {openId && <DetailDialog key={openId} id={openId} scope={scope} role={role} onClose={() => setOpenId(null)} />}
    </TeamPageFrame>
  );
}

function NoRequestsYet() {
  const { openHome } = useView();
  return (
    <EmptyPage
      icon={IconClipboardListFilled}
      title="No service requests yet"
      body="Find a Service Company in a chat, then press Request service next to its name. The request shows up here for your team."
      action={
        <Button
          size="sm"
          onClick={() => {
            setComposerDraft((draft) => draft || "Find a Service Company near ");
            openHome();
          }}
        >
          Find a Service Company
        </Button>
      }
    />
  );
}

/* Not usePaginatedQuery_experimental: when a page fails, that hook throws
   inside the Convex client's update loop, and every other query in the same
   message misses its update. This one throws into the render, where the
   section's error boundary catches it. */
function useStatusPage(scope: Scope, filter: ServiceRequestStatus | "all" | "skip"): LogStream {
  const { results, status, loadMore } = usePaginatedQuery(
    api.serviceRequests.requests.listPage,
    filter === "skip" ? "skip" : { ...scope, ...(filter === "all" ? {} : { status: filter }) },
    { initialNumItems: PAGE_SIZE },
  );
  return {
    data: status === "LoadingFirstPage" ? undefined : results,
    status: status === "LoadingFirstPage" || status === "LoadingMore" ? "pending" : "success",
    canLoadMore: status === "CanLoadMore",
    loadMore,
  };
}

function LogResults({
  scope,
  filter,
  onOpen,
}: {
  scope: Scope;
  filter: StatusFilter;
  onOpen: (id: Id<"serviceRequests">) => void;
}) {
  const [first, second, third, fourth] = statusStreams(filter);
  const main = useStatusPage(scope, first);
  const b = useStatusPage(scope, second ?? "skip");
  const c = useStatusPage(scope, third ?? "skip");
  const d = useStatusPage(scope, fourth ?? "skip");
  const log = mergeLogPages(filter === "open" ? [main, b, c, d] : [main]);
  if (log.kind === "loading") return <p role="status">Loading requests…</p>;
  if (log.kind === "error") return null;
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
  const panel = useRef<HTMLDivElement>(null);
  return (
    /* Escape or a click beside it keeps a half-written note. Close doesn't. */
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !panel.current?.querySelector("[data-unsaved]")) onClose();
      }}
    >
      <DialogContent ref={panel} className="top-0 right-0 left-auto h-dvh w-full max-w-md translate-x-0 overflow-y-auto rounded-none p-5 data-open:zoom-in-100 data-closed:zoom-out-100">
        <div className="sticky -top-5 z-10 -mx-5 -mt-5 flex items-center justify-between gap-3 bg-popover px-5 pt-5 pb-3">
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
