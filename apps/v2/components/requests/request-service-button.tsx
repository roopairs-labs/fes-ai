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
import { useTeamMember } from "@/lib/team-context";
import { RequestRecorded, RequestServiceForm, type RequestPrefill } from "./request-service-form";

/* "Request service" on a Service Company row. Only team members see it
   (no provider, no button: shared transcripts and tests stay as they
   were). The dialog and its mutation mount only once it's opened. */
export function RequestServiceButton({
  company,
  prefill,
}: {
  company: ServiceRequestCompany;
  prefill?: RequestPrefill;
}) {
  const member = useTeamMember();
  const [open, setOpen] = useState(false);
  if (!member) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Request service from ${company.name}`}
        title="Request service"
        className={ICON_ACTION}
      >
        <IconTool size={16} />
        <span className="sr-only">Request service</span>
      </button>
      {open && <RequestServiceDialog company={company} prefill={prefill} onClose={() => setOpen(false)} />}
    </>
  );
}

function RequestServiceDialog({
  company,
  prefill,
  onClose,
}: {
  company: ServiceRequestCompany;
  prefill?: RequestPrefill;
  onClose: () => void;
}) {
  const create = useMutation(api.serviceRequests.requests.create);
  const [done, setDone] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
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
              await create({ ...value, ...(threadId ? { threadId: threadId as Id<"threads"> } : {}) });
              setDone(true);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
