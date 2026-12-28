"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuth, useClerk, useUser } from "@clerk/nextjs";
import { usePathname } from "next/navigation";
import { IconTool } from "@tabler/icons-react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { nextServiceJobKey, type ServiceRequestCompany } from "@whirl/backend/convex/serviceRequests/validators";
import { useServiceQuery } from "./use-service-query";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { ICON_ACTION } from "@/components/thread/fes/listing-row";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { holdArtifactPanel } from "@/lib/artifact-panel";
import { threadIdFromPath } from "@/lib/team-access";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useTeamMember } from "@/lib/team-context";
import { withProfileAttempt } from "./card-attempt";
import { draftFor, dropDraft, keepDraft } from "./request-drafts";
import { forgetSave, saveFor, showingCard, subscribeToSaves, trackSave, type Save } from "./request-saves";
import { RequestRecorded, RequestServiceForm, StillSaving, type RequestPrefill } from "./request-service-form";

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
/** `labelled` writes the name out. Without it the button is an icon, as in a results row. */
type ButtonProps = Card & { labelled?: boolean };
type Opened = { workspaceId: string; path: string; card: string };

export function RequestServiceButton(props: ButtonProps) {
  const access = useWorkspaceModules();
  if (access.kind !== "ready" || !access.requests) return null;
  return <GrantedRequestServiceButton {...props} />;
}

function GrantedRequestServiceButton({ company, prefill, savedPhase, companyId, labelled }: ButtonProps) {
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
  const trigger = {
    onClick: () => setOpened({ workspaceId: current, path: window.location.pathname, card }),
    "aria-label": `Request service from ${company.name}`,
  };
  return (
    <>
      {labelled ? (
        <Button {...trigger} variant="outline" className="self-start px-3">
          <IconTool />
          Request service
        </Button>
      ) : (
        <button {...trigger} type="button" title="Request service" className={ICON_ACTION}>
          <IconTool size={16} />
          <span className="sr-only">Request service</span>
        </button>
      )}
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

type Attempt = { receipt: boolean; key: string; refused?: Save; next?: string };

/** Where a save leaves its card: on the receipt once it is recorded, and until
 *  then on the form with what was typed. */
export function attemptAfter(save: Save): Attempt {
  return save.state === "recorded"
    ? { receipt: true, key: save.key }
    : { receipt: false, key: save.key, refused: save };
}

/** How long a save runs before the dialog says so and can be closed. */
const SLOW_SAVE_MS = 5_000;

function useSlow(saving: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const timer = setTimeout(() => setSlow(true), SLOW_SAVE_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [saving]);
  return slow;
}

function CardDialog(props: DialogProps & { creator: string }) {
  const { company, creator, workspaceId, savedPhase, companyId, path, onClose } = props;
  const threadId = threadIdFromPath(path) as Id<"threads"> | null;
  const savedCard = threadId && savedPhase && companyId ? { threadId, savedPhase, companyId } : null;
  const asked = savedCard && {
    ...savedCard,
    source: company.source,
    expectedCreator: creator,
    workspaceId: workspaceId as Id<"workspaces">,
  };
  const own = useServiceQuery(api.serviceRequests.requests.cardAttempt, asked ?? "skip");
  const askProfile = asked && savedPhase !== "profile" ? { ...asked, savedPhase: "profile" } : null;
  const fromProfile = useServiceQuery(api.serviceRequests.requests.cardAttempt, askProfile ?? "skip");
  const recovered = askProfile ? withProfileAttempt(own, fromProfile) : own;
  const [ephemeral] = useState(() => ({ key: newRequestKey(), receipt: false }));
  const [saving, setSaving] = useState(false);
  const slow = useSlow(saving);
  const card = JSON.stringify([workspaceId, creator, path, savedPhase, company.source, companyId ?? company.name]);
  const save = useSyncExternalStore(subscribeToSaves, () => saveFor(card), () => undefined);
  const attempt = save ? attemptAfter(save) : savedCard ? recovered : ephemeral;
  useEffect(() => showingCard(card), [card]);
  useEffect(holdArtifactPanel, []);
  const close = () => {
    forgetSave(card);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && (!saving || slow)) close();
      }}
    >
      {/* z-75: in front of the company profile, which covers a phone's screen at z-70. */}
      <DialogContent
        className="top-[8vh] z-75 max-h-[84vh] max-w-md overflow-y-auto p-5"
        backdropClassName="z-75"
      >
        <DialogHeader className="mb-3">
          <DialogTitle>Request service</DialogTitle>
          <DialogDescription>Record a service request for your team.</DialogDescription>
        </DialogHeader>
        {save?.state === "waiting" && !saving ? (
          <StillSaving onClose={close} />
        ) : attempt instanceof Error ? (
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
            onClose={close}
            attempt={attempt}
            threadId={threadId}
            saved={!!savedCard}
            card={card}
            saving={saving}
            slow={slow}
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
  card,
  saving,
  slow,
  setSaving,
}: DialogProps & {
  creator: string;
  attempt: Attempt;
  saved: boolean;
  threadId: Id<"threads"> | null;
  /** Names this card to request-saves.ts. */
  card: string;
  saving: boolean;
  slow: boolean;
  setSaving: (value: boolean) => void;
}) {
  const create = useMutation(api.serviceRequests.requests.createBound);
  // The signed-in person's own name, already loaded with the session. Never a
  // phone, never another account's details; the field stays editable.
  const { user } = useUser();
  const ownName = user?.id === creator ? (user.fullName?.trim() ?? "") : "";
  const clerk = useClerk();
  // Pin this draft to the job it opened on, even if another tab submits first.
  const [job, setJob] = useState(attempt);
  // A company opened from another search starts with what that search was given.
  const draftKey = JSON.stringify([card, prefill]);
  if (job.receipt) {
    const nextKey = saved ? (job.next ?? nextServiceJobKey(job.key)) : null;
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
      draft={draftFor(draftKey)}
      refused={job.refused}
      saving={saving}
      slow={slow}
      onType={(fields) => keepDraft(draftKey, fields)}
      onCancel={() => {
        if (!saving) dropDraft(draftKey);
        onClose();
      }}
      onSubmit={async (value) => {
        if (window.location.pathname !== path) {
          onClose();
          return;
        }
        setSaving(true);
        try {
          const sending = create({
            ...value,
            workspaceId: workspaceId as Id<"workspaces">,
            expectedCreator: creator,
            requestKey: job.key,
            ...(threadId ? { threadId } : {}),
          });
          trackSave(card, { key: job.key, sent: value }, sending, () => clerk.user?.id === creator);
          await sending;
          dropDraft(draftKey);
          setJob({ receipt: true, key: job.key });
        } finally {
          setSaving(false);
        }
      }}
    />
  );
}
