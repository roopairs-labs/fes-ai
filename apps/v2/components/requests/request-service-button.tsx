"use client";

import { useState } from "react";
import { IconTool } from "@tabler/icons-react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { ServiceRequestCompany } from "@whirl/backend/convex/serviceRequests/validators";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { ICON_ACTION } from "@/components/thread/fes/listing-row";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { threadIdFromPath } from "@/lib/team-access";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useTeamMember } from "@/lib/team-context";
import { RequestRecorded, RequestServiceForm, type RequestPrefill } from "./request-service-form";

/** The workspace an open dialog still belongs to, or null once the member
 *  it opened for is gone or now in another workspace. A closed dialog
 *  (`openedIn` null) belongs to nobody. */
export function boundWorkspace(openedIn: string | null, member: { workspaceId: string | null } | null): string | null {
  return openedIn !== null && member?.workspaceId === openedIn ? openedIn : null;
}

/** One per opened form: the server returns the first row for a retried key. */
export function newRequestKey(): string {
  return crypto.randomUUID();
}

type RequestServiceProps = { company: ServiceRequestCompany; prefill?: RequestPrefill };

/* "Request service" on a Service Company row. Only team members see it
   (no provider or no workspace, no button: shared transcripts and tests
   stay as they were). The dialog and its mutation mount only once it's opened, bound to
   the workspace it opened in; a workspace change closes it, and the server
   refuses a submission that arrives after one. */
export function RequestServiceButton(props: RequestServiceProps) {
  const access = useWorkspaceModules();
  if (access.kind !== "ready" || !access.requests) return null;
  return <GrantedRequestServiceButton {...props} />;
}

function GrantedRequestServiceButton({ company, prefill }: RequestServiceProps) {
  const member = useTeamMember();
  const [openedIn, setOpenedIn] = useState<string | null>(null);
  const workspaceId = boundWorkspace(openedIn, member);
  // Forget a dialog whose workspace went away, so switching back never revives it.
  if (openedIn !== null && workspaceId === null) setOpenedIn(null);
  // No workspace yet means nothing to bind a request to.
  const current = member?.workspaceId ?? null;
  if (current === null) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpenedIn(current)}
        aria-label={`Request service from ${company.name}`}
        title="Request service"
        className={ICON_ACTION}
      >
        <IconTool size={16} />
        <span className="sr-only">Request service</span>
      </button>
      {workspaceId !== null && (
        <RequestServiceDialog
          key={workspaceId}
          workspaceId={workspaceId}
          company={company}
          prefill={prefill}
          onClose={() => setOpenedIn(null)}
        />
      )}
    </>
  );
}

function RequestServiceDialog({
  workspaceId,
  company,
  prefill,
  onClose,
}: {
  workspaceId: string;
  company: ServiceRequestCompany;
  prefill?: RequestPrefill;
  onClose: () => void;
}) {
  const create = useMutation(api.serviceRequests.requests.create);
  const [requestKey] = useState(newRequestKey);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        // Closing mid-save would hide whether it was recorded.
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent className="top-[8vh] max-h-[84vh] max-w-md overflow-y-auto p-5">
        <DialogHeader className="mb-3">
          <DialogTitle>Request service</DialogTitle>
          <DialogDescription>Record a service request for your team.</DialogDescription>
        </DialogHeader>
        {done ? (
          <RequestRecorded company={company} onDone={onClose} />
        ) : (
          <RequestServiceForm
            company={company}
            {...(prefill ? { prefill } : {})}
            onCancel={onClose}
            onSubmit={async (value) => {
              const threadId = threadIdFromPath(window.location.pathname);
              setSaving(true);
              try {
                await create({
                  ...value,
                  workspaceId: workspaceId as Id<"workspaces">,
                  requestKey,
                  ...(threadId ? { threadId: threadId as Id<"threads"> } : {}),
                });
              } finally {
                setSaving(false);
              }
              setDone(true);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
