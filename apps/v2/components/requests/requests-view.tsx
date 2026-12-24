"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { TeamPageFrame } from "@/components/team/team-parts";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useTeamMember } from "@/lib/team-context";
import { useOptionalQuery } from "@/lib/use-optional-query";
import { RequestDetail, RequestsList, type RequestRow, type StatusFilter } from "./requests-parts";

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
  const rows = useOptionalQuery(api.serviceRequests.requests.list, member ? {} : "skip", "service-requests") as
    | RequestRow[]
    | undefined;
  const updateStatus = useMutation(api.serviceRequests.requests.updateStatus);
  const [filter, setFilter] = useState<StatusFilter>("open");
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows?.find((row) => row._id === openId) ?? null;

  return (
    <TeamPageFrame
      title="Requests"
      description="Service requests your team recorded. They are not sent to the Service Company automatically yet."
    >
      {rows === undefined ? (
        <p className="text-sm text-muted-foreground">Loading requests</p>
      ) : (
        <RequestsList rows={rows} filter={filter} onFilter={setFilter} onOpen={(row) => setOpenId(row._id)} />
      )}
      <Dialog
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpenId(null);
        }}
      >
        <DialogContent className="top-0 right-0 left-auto h-dvh w-full max-w-md translate-x-0 overflow-y-auto rounded-none p-5 data-open:zoom-in-100 data-closed:zoom-out-100">
          {open && member && (
            <>
              <DialogTitle className="mb-3">{open.equipment}</DialogTitle>
              <RequestDetail
                row={open}
                role={member.role}
                onUpdate={async (status, note) => {
                  await updateStatus({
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
