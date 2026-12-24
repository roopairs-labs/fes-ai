import {
  STATUS_LABELS,
  TERMINAL_STATUSES,
  type ServiceRequestStatus,
} from "@whirl/backend/convex/serviceRequests/validators";

/* What someone without a status change left sees. A teammate can finish or
   cancel a request while its creator is still writing a note; the note is
   kept on screen to copy, and nothing can be sent. */
export function LockedStatus({
  status,
  mine,
  note,
  error,
}: {
  status: ServiceRequestStatus;
  mine: boolean;
  note: string;
  error: string | null;
}) {
  const finished = mine && TERMINAL_STATUSES.includes(status);
  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3 text-[12.5px]" aria-label="Status">
      <p className="text-muted-foreground">
        {finished
          ? `This request is ${STATUS_LABELS[status].toLowerCase()}. Only an admin can reopen it.`
          : "Only the person who made this request or an admin can change it."}
      </p>
      {note.trim() && (
        <>
          <p className="text-muted-foreground">Your note wasn’t saved. Copy it if you still need it.</p>
          <textarea
            aria-label="Unsent note"
            readOnly
            rows={2}
            value={note}
            className="resize-none rounded-lg bg-transparent px-3 py-2 text-[13px] ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
