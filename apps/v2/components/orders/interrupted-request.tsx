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
  const { data: receipt, failed: refused } = useQueryResult(
    api.procurement.manualReceipt,
    failed ? "skip" : { workspaceId, expectedActorUserId: userId, requestKey },
    "Last purchase request",
  );
  if (refused && !failed) setFailed(true);
  return (
    <section className="flex flex-col gap-3 text-sm">
      <p role="status">
        {failed ? "Couldn’t check your last request. Look for it in Orders before you send it again."
          : receipt === undefined ? "Checking your last request…"
          : receipt === null ? "Your last request wasn’t confirmed. To avoid a duplicate, retry it with the same details. This tab didn’t save the form."
          : "Your last request was recorded. You don’t need to send it again."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        {(failed || receipt !== undefined) && (
          <Button variant="outline" onClick={onSeparate}>Start a separate request</Button>
        )}
        {failed && <Button onClick={() => setFailed(false)}>Check again</Button>}
        {receipt && <Button onClick={() => onView(receipt)}>View request</Button>}
        {receipt === null && <Button onClick={onRetry}>Retry the same request</Button>}
      </div>
    </section>
  );
}
