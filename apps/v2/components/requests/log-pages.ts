import type { FunctionReturnType } from "convex/server";
import type { ServiceRequestStatus } from "@whirl/backend/convex/serviceRequests/validators";
import type { api } from "@whirl/backend/convex/_generated/api";

export type LogRow = FunctionReturnType<typeof api.serviceRequests.requests.listPage>["page"][number];
export type LogStream = {
  data: LogRow[] | undefined;
  status: "pending" | "success" | "error";
  canLoadMore: boolean;
  loadMore: (count: number) => void;
};
export const PAGE_SIZE = 25;
export type StatusFilter = ServiceRequestStatus | "all" | "open";
export function statusStreams(filter: StatusFilter) {
  return filter === "open" ? (["submitted", "contacted", "scheduled", "draft"] as const) : ([filter] as const);
}

function newestFirst(a: LogRow, b: LogRow) {
  return b.updatedAt - a.updatedAt || b._creationTime - a._creationTime;
}

// Each status has its own newest-first index. Only display the prefix known to
// precede every unread row; otherwise an older row can jump ahead of a newer job.
export function mergeLogPages(streams: LogStream[]) {
  if (streams.some((s) => s.status === "error")) return { kind: "error" } as const;
  if (streams.some((s) => !s.data)) return { kind: "loading" } as const;
  const unfinished = streams.filter((s) => s.canLoadMore || s.status === "pending");
  const tail = (s: LogStream) => s.data?.at(-1);
  const next = unfinished.reduce<LogStream | undefined>((first, stream) => {
    const a = tail(stream),
      b = first && tail(first);
    return !first || !a || (b && newestFirst(a, b) < 0) ? stream : first;
  }, undefined);
  const limit = next && tail(next);
  const loaded = streams.length === 1 ? streams[0].data! : streams.flatMap((s) => s.data ?? []).sort(newestFirst);
  const rows = !next || streams.length === 1 ? loaded : loaded.filter((r) => limit && newestFirst(r, limit) <= 0);
  return {
    kind: "ready",
    rows,
    more: !!next,
    loadingMore: unfinished.some((s) => s.status === "pending"),
    loadMore: () => {
      // With interleaved statuses, fetching only the first blocker can reveal
      // just one job per click. Fetch each stream blocking the next page instead.
      const goal = loaded[rows.length + PAGE_SIZE - 1];
      for (const stream of unfinished) {
        const last = tail(stream);
        if (stream.canLoadMore && (!goal || !last || newestFirst(last, goal) < 0)) stream.loadMore(PAGE_SIZE);
      }
    },
  } as const;
}
