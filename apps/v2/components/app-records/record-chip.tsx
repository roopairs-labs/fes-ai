"use client";

import { useEffect, useMemo, useState } from "react";
import { IconExternalLink, IconLink } from "@tabler/icons-react";
import { useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { recordHttpsUrl, type AppRecord } from "@whirl/backend/convex/appRecords/value";

import { readKey, useKeySession } from "@/lib/locked/keyring";
import { openAttachedRecord } from "./locked-record";

function RecordLink({ record }: { record: AppRecord }) {
  const url = recordHttpsUrl(record.url);
  if (!url) return null;
  return (
    <a
      aria-label={`Open attached record: ${record.label} (opens in a new tab)`}
      className="inline-flex h-8 min-w-0 max-w-[min(35vw,14rem)] items-center gap-1.5 rounded-full border border-border bg-surface px-2 text-xs font-medium text-foreground outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      title={record.label}
    >
      <IconLink aria-hidden="true" size={14} className="shrink-0" />
      <bdi className="min-w-0 truncate">{record.label}</bdi>
      <IconExternalLink aria-hidden="true" size={12} className="shrink-0 text-muted-foreground" />
    </a>
  );
}

function OpenedRecordLink({ threadId, sealed }: { threadId: string; sealed: string }) {
  const [record, setRecord] = useState<AppRecord | "error" | null>(null);
  useEffect(() => {
    let active = true;
    const key = readKey(threadId);
    if (key) {
      void openAttachedRecord(key, sealed).then(
        ({ openedAppRecord }) => { if (active) setRecord(openedAppRecord.value); },
        () => { if (active) setRecord("error"); },
      );
    }
    return () => { active = false; };
  }, [threadId, sealed]);
  if (record === "error") return <span role="status" className="text-xs text-muted-foreground">Couldn&apos;t open attached record</span>;
  return record ? <RecordLink record={record} /> : null;
}

export function AppRecordChip({ threadId, locked }: { threadId: string; locked: boolean }) {
  const session = useKeySession(locked ? threadId : null);
  const mayRead = !locked || session !== null;
  const requests = useMemo(() => {
    const queries: RequestForQueries = {};
    if (mayRead) queries.record = { query: api.appRecords.attachment.forOwner, args: { threadId: threadId as Id<"threads"> } };
    return queries;
  }, [mayRead, threadId]);
  const result = useQueries(requests).record as FunctionReturnType<typeof api.appRecords.attachment.forOwner> | Error | undefined;
  if (!result || result instanceof Error) return null;
  if (result.kind === "record") return locked ? null : <RecordLink record={result.value} />;
  return locked && session !== null
    ? <OpenedRecordLink key={`${threadId}:${session}:${result.value}`} threadId={threadId} sealed={result.value} />
    : null;
}
