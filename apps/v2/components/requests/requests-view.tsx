"use client";

import { useAuth } from "@clerk/nextjs";
import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { TeamPageFrame } from "@/components/team/team-parts";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useTeamMember } from "@/lib/team-context";
import { useServiceQuery } from "./use-service-query";
import { ownedId, RequestDetail, RequestsList, type StatusFilter } from "./requests-parts";

/** /requests: the team's service requests, newest activity first. */
export function RequestsView() {
  return (
    <WorkspaceModulePage module="requests">
      <RequestsPanel />
    </WorkspaceModulePage>
  );
}

function RequestsPanel() {
  const member = useTeamMember();
  const result = useServiceQuery(api.serviceRequests.requests.list, member ? {} : "skip");
  const rows = result instanceof Error ? undefined : result;
  const updateStatus = useMutation(api.serviceRequests.requests.updateStatus);
  const [filter, setFilter] = useState<StatusFilter>("open");
  /* An opened request belongs to the person and workspace that opened it.
     Signing out, a new person on a shared tablet or a workspace switch
     forgets it, so it never pops back open for someone else. */
  const { userId } = useAuth();
  const owner = member?.workspaceId && userId ? `${member.workspaceId}:${userId}` : null;
  const [opened, setOpened] = useState<{ id: string; owner: string } | null>(null);
  const openId = ownedId(opened, owner);
  if (opened !== null && openId === null) setOpened(null);
  const open = rows?.find((row) => row._id === openId) ?? null;

  return (
    <TeamPageFrame
      title="Requests"
      description="Your team’s service log. Recording a request does not contact the Service Company."
    >
      {result instanceof Error ? (
        <p role="alert" className="text-sm">Couldn’t load requests. Refresh to try again.</p>
      ) : rows === undefined ? (
        <p className="text-sm text-muted-foreground">Loading requests</p>
      ) : (
        <RequestsList rows={rows} filter={filter} onFilter={setFilter} onOpen={(row) => owner && setOpened({ id: row._id, owner })} />
      )}
      <Dialog
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpened(null);
        }}
      >
        <DialogContent className="top-0 right-0 left-auto h-dvh w-full max-w-md translate-x-0 overflow-y-auto rounded-none p-5 data-open:zoom-in-100 data-closed:zoom-out-100">
          {open && member && userId && (
            <>
              <DialogTitle className="mb-3">{open.equipment}</DialogTitle>
              <RequestDetail
                row={open}
                role={member.role}
                onUpdate={async (status, note) => {
                  await updateStatus({
                    expectedActorUserId: userId,
                    id: open._id as Id<"serviceRequests">,
                    status,
                    ...(note ? { note } : {}),
                  });
                }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </TeamPageFrame>
  );
}
