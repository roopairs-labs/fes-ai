"use client";

import { useState } from "react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { useQueryResult } from "@/lib/use-optional-query";

/** Never submit on recovery. A missing receipt can still be in flight, so
 *  the retry keeps its original key even when no record is visible yet. */
export function InterruptedRequest({
  workspaceId, userId, requestKey, onView, onRetry, onSeparate, onClose,
}: {
  workspaceId: Id<"workspaces">;
  userId: string;
  requestKey: string;
  onView: (id: string) => void;
  onRetry: () => void;
  onSeparate: () => void;
  onClose: () => void;
}) {
  /* A failed check stops asking until Check again: the answer to one that's
     still open would be the same failure. */
  const [failed, setFailed] = useState(false);
  const check = useQueryResult(
    api.procurement.manualReceipt,
    failed ? "skip" : { workspaceId, expectedActorUserId: userId, requestKey },
    "Last purchase request",
  );
  if (check.failed && !failed) setFailed(true);
  const receipt = check.data;
  return (
    <section className="flex flex-col gap-3 text-sm">
      <p role="status">
        {failed ? "We couldn't check whether your last request went through. Look for it in the list, or check again."
          : receipt === undefined ? "Checking your last request…"
          : receipt === null ? "We couldn't confirm your last request. If it isn't in the list, fill it in again."
          : "Your last request was recorded. You don't need to send it again."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        {(failed || receipt !== undefined) && (
          <Button variant="outline" onClick={onSeparate}>Start a separate request</Button>
        )}
        {failed && <Button onClick={() => setFailed(false)}>Check again</Button>}
        {receipt && <Button onClick={() => onView(receipt)}>View request</Button>}
        {receipt === null && <Button onClick={onRetry}>Fill it in again</Button>}
      </div>
    </section>
  );
}
