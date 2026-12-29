"use client";

import { AgentBadge } from "@/components/agents/agent-badge";
import { AppRecordChip } from "@/components/app-records/record-chip";
import { ThreadFilesMenu } from "./thread-files-menu";
import { ThreadShare } from "./thread-share";

/* The cluster in a thread's top-right corner: the files menu (documents,
   visualizations, attachments) and the share control. It sits in the strip
   chat-view.tsx keeps clear above the transcript, so no row ever scrolls
   under it. Mounted there only while a thread is open and the viewer is
   signed in.

   A locked thread has neither of those controls: it can hold
   no artifacts (nothing may write them in the clear) and can't be shared at
   all, since a viewer would have no key. */

export function ThreadToolbar({
  threadId,
  locked = false,
}: {
  threadId: string;
  locked?: boolean;
}) {
  if (locked) return <AppRecordChip key={threadId} threadId={threadId} locked />;
  return (
    <div className="flex items-center gap-1.5">
      <AppRecordChip key={`record:${threadId}`} threadId={threadId} locked={false} />
      <AgentBadge threadId={threadId} />
      <ThreadFilesMenu threadId={threadId} />
      <ThreadShare key={threadId} threadId={threadId} />
    </div>
  );
}
