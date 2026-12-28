"use client";

import { teamErrorText } from "@/lib/team-access";
import { useState } from "react";
import {
  requestRevision,
  SERVICE_REQUEST_STATUSES,
  STATUS_LABELS,
  statusChangeProblem,
  type ServiceRequestCompany,
  type ServiceRequestStatus,
  type ServiceRequestUrgency,
  type TeamRole,
} from "@whirl/backend/convex/serviceRequests/validators";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { LogRow, StatusFilter } from "./log-pages";
import { cn } from "@/lib/utils";
import { NOT_SENT_LINE } from "./request-copy";
import { LockedStatus } from "./locked-status";
import { neededBy, useToday } from "./needed-by";
import { CallCompany } from "./request-service-form";
import {
  conflictRevision,
  editDraft,
  EMPTY_DRAFT,
  isStale,
  planSend,
  rebaseDraft,
  type StatusDraft,
  type StatusEdit,
} from "./status-draft";

/* The Requests page's pieces, presentational so tests render them. */

export type RequestRow = {
  _id: string;
  _creationTime: number;
  company: ServiceRequestCompany;
  equipment: string;
  brand?: string;
  model?: string;
  problem: string;
  urgency: ServiceRequestUrgency;
  siteName?: string;
  zip: string;
  contactName: string;
  contactPhone: string;
  status: ServiceRequestStatus;
  statusHistory: { status: ServiceRequestStatus; at: number; by: string; note?: string }[];
  createdAt: number;
  updatedAt: number;
  mine: boolean;
};

export const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "all", label: "All" },
  ...SERVICE_REQUEST_STATUSES.filter((status) => status !== "draft").map((status) => ({
    value: status,
    label: STATUS_LABELS[status],
  })),
];

/** Statuses this person may move the request to (same rule as the server). */
export function nextStatuses(row: RequestRow, role: TeamRole): ServiceRequestStatus[] {
  return SERVICE_REQUEST_STATUSES.filter(
    (to) => statusChangeProblem({ role, isCreator: row.mine, from: row.status, to }) === null,
  );
}

const CHIP_TONE: Record<ServiceRequestStatus, string> = {
  draft: "bg-foreground/[0.06] text-muted-foreground",
  submitted: "bg-foreground/[0.08] text-foreground",
  contacted: "bg-foreground/[0.08] text-foreground",
  scheduled: "bg-foreground/[0.12] text-foreground",
  completed: "bg-foreground/[0.06] text-muted-foreground",
  cancelled: "bg-foreground/[0.04] text-muted-foreground line-through",
};

export function StatusChip({ status }: { status: ServiceRequestStatus }) {
  return (
    <span data-status={status} className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-medium", CHIP_TONE[status])}>
      {STATUS_LABELS[status]}
    </span>
  );
}

const when = (at: number) =>
  new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function RequestFilters({
  filter,
  onFilter,
}: {
  filter: StatusFilter;
  onFilter: (filter: StatusFilter) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter by status">
      {FILTERS.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={filter === option.value}
          onClick={() => onFilter(option.value)}
          className={cn(
            "rounded-full px-2.5 py-1 text-[12.5px] ring-1 ring-border transition-colors",
            filter === option.value ? "bg-foreground text-surface" : "hover:bg-foreground/[0.05]",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function RequestsList({
  rows,
  filter,
  onOpen,
  more,
  loadingMore,
  loadMore,
}: {
  rows: LogRow[];
  filter: StatusFilter;
  onOpen: (id: LogRow["_id"]) => void;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => void;
}) {
  const today = useToday();
  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <p className="rounded-lg border border-border p-6 text-center text-sm text-muted-foreground">
          {more
            ? "The log hasn’t reached the end yet. Load more to continue."
            : filter === "all"
              ? "No service requests yet."
              : filter === "open"
                ? "No open service requests."
                : "No service requests with this status."}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((row) => (
            <li key={row._id}>
              <button
                type="button"
                onClick={() => onOpen(row._id)}
                className="block w-full px-4 py-3 text-left hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className="flex items-start gap-3">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {row.equipment}
                    {row.brand ? ` · ${row.brand}` : ""}
                  </span>
                  <StatusChip status={row.status} />
                </span>
                <span className="block text-[12.5px] text-muted-foreground lg:flex">
                  <span className="lg:truncate">{row.companyName}</span>
                  <span className="lg:shrink-0 lg:whitespace-pre">
                    {" · "}
                    {neededBy(row.urgency, row._creationTime, today)}
                  </span>
                  <span className="block lg:shrink-0 lg:whitespace-pre">
                    <span className="hidden lg:inline"> · </span>
                    {row.zip} · Updated {when(row.updatedAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <Button variant="outline" disabled={loadingMore} onClick={loadMore}>
          {loadingMore ? "Loading more…" : "Load more"}
        </Button>
      )}
    </div>
  );
}

export function RequestDetail({
  row,
  role,
  onUpdate,
}: {
  row: RequestRow;
  role: TeamRole;
  /** `expectedRevision` is the version the person acted on. The server refuses the change if the request moved since. */
  onUpdate: (status: ServiceRequestStatus, note: string | undefined, expectedRevision: number) => Promise<void>;
}) {
  const today = useToday();
  const options = nextStatuses(row, role);
  const revision = requestRevision(row);
  const [draft, setDraft] = useState<StatusDraft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The version this person's last change made.
  const [saved, setSaved] = useState<number | null>(null);
  const { next, note } = draft;
  // Our own change lands before the mutation resolves; that is not someone else's edit.
  const changed = !busy && isStale(draft, revision);
  const edit = (patch: StatusEdit) => setDraft((current) => editDraft(current, patch, revision));

  const apply = async (status: ServiceRequestStatus) => {
    const plan = planSend(draft, revision);
    if (plan.kind === "changed") {
      setDraft(plan.draft);
      setError(
        `This request changed to ${STATUS_LABELS[row.status]} while you were editing. Nothing was saved. Your note is kept; choose again.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await onUpdate(status, note.trim() || undefined, plan.expectedRevision);
      setDraft(EMPTY_DRAFT);
      setSaved(plan.expectedRevision + 1);
    } catch (err) {
      const conflict = conflictRevision(err);
      if (conflict) setDraft(rebaseDraft(draft, conflict.revision ?? plan.expectedRevision));
      setError(teamErrorText(err, "Couldn't update. Try again."));
    } finally {
      setBusy(false);
    }
  };

  /** Cancelling asks first, whichever way it was chosen. */
  const choose = (status: ServiceRequestStatus) => {
    if (status === "cancelled") edit({ cancelling: true });
    else void apply(status);
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-2">
        <StatusChip status={row.status} />
        <span className="text-[12.5px] text-muted-foreground">{neededBy(row.urgency, row._creationTime, today)}</span>
      </div>
      <section className="rounded-lg bg-foreground/[0.04] px-3 py-2">
        <div className="font-medium">{row.company.name}</div>
        {row.company.sourceLabel && <div className="text-[12px] text-muted-foreground">{row.company.sourceLabel}</div>}
        <div className="mt-1">
          <CallCompany company={row.company} />
        </div>
        <p className="mt-1 text-[12px] text-muted-foreground">{NOT_SENT_LINE}</p>
      </section>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Equipment</dt>
        <dd>{[row.equipment, row.brand, row.model].filter(Boolean).join(" · ")}</dd>
        <dt className="text-muted-foreground">Problem</dt>
        <dd className="whitespace-pre-wrap">{row.problem}</dd>
        {row.siteName && (
          <>
            <dt className="text-muted-foreground">Site</dt>
            <dd>{row.siteName}</dd>
          </>
        )}
        <dt className="text-muted-foreground">ZIP</dt>
        <dd>{row.zip}</dd>
        <dt className="text-muted-foreground">Contact</dt>
        <dd>
          {row.contactName} · {row.contactPhone}
        </dd>
      </dl>
      <section>
        <h3 className="mb-1.5 text-[13px] font-semibold">History</h3>
        <ol className="flex flex-col gap-1.5" aria-label="Status history">
          {row.statusHistory.map((entry, i) => (
            <li key={`${entry.at}-${i}`} className="flex flex-wrap items-baseline gap-2 text-[12.5px]">
              <StatusChip status={entry.status} />
              <span className="text-muted-foreground">{when(entry.at)}</span>
              {entry.note && <span className="basis-full pl-1">{entry.note}</span>}
            </li>
          ))}
        </ol>
      </section>
      {options.length > 0 ? (
        <section className="flex flex-col gap-2 border-t border-border pt-3" aria-label="Update status">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="New status"
              disabled={busy}
              value={next}
              onChange={(event) => edit({ next: event.target.value as ServiceRequestStatus })}
              className="h-9 rounded-lg bg-transparent px-2 text-[13px] ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="">Change status</option>
              {options.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
            </select>
            <Button disabled={!next || busy} onClick={() => next && choose(next)}>
              Update
            </Button>
            {options.includes("cancelled") && (
              <Button variant="ghost" disabled={busy} onClick={() => choose("cancelled")}>
                Cancel request
              </Button>
            )}
          </div>
          <input
            aria-label="Note"
            data-unsaved={note.trim() !== "" || undefined}
            readOnly={busy}
            placeholder="Note (optional)"
            maxLength={500}
            value={note}
            onChange={(event) => edit({ note: event.target.value })}
            className="h-9 rounded-lg bg-transparent px-3 text-[13px] ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {error && (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
        </section>
      ) : (
        <LockedStatus status={row.status} mine={row.mine} note={note} error={error} />
      )}
      {/* Here from the start: a screen reader only reads out what changes in a line it knows. */}
      <p role="status" className="text-[13px] text-muted-foreground">
        {changed
          ? "Someone changed this request while you were editing. Check its history before you save."
          : saved === revision && `Status changed to ${STATUS_LABELS[row.status]}.`}
      </p>
      <ConfirmDialog
        open={!!draft.cancelling}
        onOpenChange={(cancelling) => edit({ cancelling })}
        title="Cancel this request?"
        message="It stays in your team’s log, and only an admin can reopen it. FES AI does not contact the Service Company, so call them if a visit is planned."
        confirmLabel="Cancel request"
        cancelLabel="Keep request"
        destructive
        onConfirm={() => void apply("cancelled")}
      />
    </div>
  );
}
