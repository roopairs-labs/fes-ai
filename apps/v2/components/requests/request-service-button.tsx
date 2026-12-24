"use client";

import { useEffect, useState } from "react";
import { useAuth, useUser } from "@clerk/nextjs";
import { usePathname } from "next/navigation";
import { IconTool } from "@tabler/icons-react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { nextServiceJobKey, type ServiceRequestCompany } from "@whirl/backend/convex/serviceRequests/validators";
import { useServiceQuery } from "./use-service-query";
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

/** A card without a saved address must never share a key with another opened form. */
export function newRequestKey(): string {
  return crypto.randomUUID();
}

type Card = { company: ServiceRequestCompany; prefill?: RequestPrefill; savedPhase?: string; companyId?: string };
type Opened = { workspaceId: string; path: string; card: string };

export function RequestServiceButton(props: Card) {
  const access = useWorkspaceModules();
  if (access.kind !== "ready" || !access.requests) return null;
  return <GrantedRequestServiceButton {...props} />;
}

function GrantedRequestServiceButton({ company, prefill, savedPhase, companyId }: Card) {
  const member = useTeamMember();
  const [opened, setOpened] = useState<Opened | null>(null);
  const card = JSON.stringify([savedPhase, company.source, companyId]);
  const openedIn = opened?.workspaceId ?? null;
  const workspaceId = boundWorkspace(openedIn, member);
  // Forget a dialog whose workspace went away, so switching back never revives it.
  if (opened && (workspaceId === null || opened.card !== card)) setOpened(null);
  // No workspace yet means nothing to bind a request to.
  const current = member?.workspaceId ?? null;
  if (current === null) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpened({ workspaceId: current, path: window.location.pathname, card })}
        aria-label={`Request service from ${company.name}`}
        title="Request service"
        className={ICON_ACTION}
      >
        <IconTool size={16} />
        <span className="sr-only">Request service</span>
      </button>
      {opened && workspaceId !== null && opened.card === card && (
        <RequestServiceDialog
          key={workspaceId}
          workspaceId={workspaceId}
          company={company}
          prefill={prefill}
          path={opened.path}
          savedPhase={savedPhase}
          companyId={companyId}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}

type DialogProps = Card & { workspaceId: string; path: string; onClose: () => void };

export function sameRequestContext(
  creator: string | null | undefined,
  userId: string | null | undefined,
  openedPath: string,
  path: string | null,
) {
  return !!creator && creator === userId && openedPath === path;
}

function RequestServiceDialog(props: DialogProps) {
  const { userId } = useAuth();
  const path = usePathname();
  const [creator] = useState(userId);
  const stale = !sameRequestContext(creator, userId, props.path, path);
  const { onClose } = props;
  useEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  if (stale || !creator) return null;
  return <CardDialog {...props} creator={creator} />;
}

type Attempt = { receipt: boolean; key: string };

function CardDialog(props: DialogProps & { creator: string }) {
  const { company, creator, workspaceId, savedPhase, companyId, path, onClose } = props;
  const threadId = threadIdFromPath(path) as Id<"threads"> | null;
  const savedCard = threadId && savedPhase && companyId ? { threadId, savedPhase, companyId } : null;
  const recovered = useServiceQuery(
    api.serviceRequests.requests.cardAttempt,
    savedCard
      ? {
          ...savedCard,
          source: company.source,
          expectedCreator: creator,
          workspaceId: workspaceId as Id<"workspaces">,
        }
      : "skip",
  );
  const [ephemeral] = useState(() => ({ key: newRequestKey(), receipt: false }));
  const attempt = savedCard ? recovered : ephemeral;
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <DialogContent className="top-[8vh] max-h-[84vh] max-w-md overflow-y-auto p-5">
        <DialogHeader className="mb-3">
          <DialogTitle>Request service</DialogTitle>
          <DialogDescription>Record a service request for your team.</DialogDescription>
        </DialogHeader>
        {attempt instanceof Error ? (
          <div className="flex flex-col gap-3">
            <p role="alert">Couldn’t check for a recorded request. Check Requests before trying again.</p>
            <button type="button" className="self-end text-sm underline" onClick={onClose}>Close</button>
          </div>
        ) : attempt === undefined ? (
          <p role="status">Checking for a recorded request…</p>
        ) : attempt === null ? (
          <p role="alert">This chat or account changed. Close this request and start again.</p>
        ) : (
          <CardJob
            {...props}
            attempt={attempt}
            threadId={threadId}
            saved={!!savedCard}
            saving={saving}
            setSaving={setSaving}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CardJob({
  company,
  prefill,
  creator,
  workspaceId,
  path,
  onClose,
  attempt,
  saved,
  threadId,
  saving,
  setSaving,
}: DialogProps & {
  creator: string;
  attempt: Attempt;
  saved: boolean;
  threadId: Id<"threads"> | null;
  saving: boolean;
  setSaving: (value: boolean) => void;
}) {
  const create = useMutation(api.serviceRequests.requests.createBound);
  // The signed-in person's own name, already loaded with the session. Never a
  // phone, never another account's details; the field stays editable.
  const { user } = useUser();
  const ownName = user?.id === creator ? (user.fullName?.trim() ?? "") : "";
  // Pin this draft to the job it opened on, even if another tab submits first.
  const [job, setJob] = useState(attempt);
  if (job.receipt) {
    const nextKey = saved ? nextServiceJobKey(job.key) : null;
    return (
      <RequestRecorded
        company={company}
        onDone={onClose}
        onAnother={nextKey || !saved ? () => setJob({ receipt: false, key: nextKey ?? newRequestKey() }) : undefined}
      />
    );
  }
  return (
    <RequestServiceForm
      key={job.key}
      company={company}
      prefill={prefill}
      defaultContactName={ownName}
      saving={saving}
      onCancel={onClose}
      onSubmit={async (value) => {
        if (window.location.pathname !== path) {
          onClose();
          return;
        }
        setSaving(true);
        try {
          await create({
            ...value,
            workspaceId: workspaceId as Id<"workspaces">,
            expectedCreator: creator,
            requestKey: job.key,
            ...(threadId ? { threadId } : {}),
          });
          setJob({ receipt: true, key: job.key });
        } finally {
          setSaving(false);
        }
      }}
    />
  );
}
