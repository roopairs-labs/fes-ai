"use client";

import { useMemo } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";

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
  const queries = useMemo((): RequestForQueries => ({
    receipt: {
      query: api.procurement.manualReceipt,
      args: { workspaceId, expectedActorUserId: userId, requestKey },
    },
  }), [workspaceId, userId, requestKey]);
  const { receipt } = useQueries(queries);
  const found = typeof receipt === "string";
  return (
    <section className="flex flex-col gap-3 text-sm">
      <p role="status">
        {receipt === undefined ? "Checking your last request…"
          : found ? "Your last request was recorded. You don’t need to send it again."
          : receipt === null ? "Your last request wasn’t confirmed. To avoid a duplicate, retry it with the same details. This tab didn’t save the form."
          : "Couldn’t check your last request. Check Orders before you try again."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Close</Button>
        {(found || receipt === null) && <Button variant="outline" onClick={onSeparate}>Start a separate request</Button>}
        {found && <Button onClick={() => onView(receipt)}>View request</Button>}
        {receipt === null && <Button onClick={onRetry}>Retry the same request</Button>}
      </div>
    </section>
  );
}
