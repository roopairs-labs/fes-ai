// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SERVICE_REQUEST_STATUSES, TERMINAL_STATUSES } from "@whirl/backend/convex/serviceRequests/validators";
import { mergeLogPages, statusStreams, type LogRow, type LogStream } from "./log-pages";
import { LockedStatus } from "./locked-status";
import { nextStatuses, RequestDetail, RequestFilters, RequestsList, type RequestRow } from "./requests-parts";

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const row = (over: Partial<RequestRow>): RequestRow => ({
  _id: "r1",
  _creationTime: 1,
  company: { name: "Bay Cold Service", phone: "4155550100", source: "fes" },
  equipment: "Walk-in cooler",
  brand: "True",
  problem: "Warm box",
  urgency: "today",
  zip: "94122",
  contactName: "Jo",
  contactPhone: "415-555-0199",
  status: "submitted",
  statusHistory: [
    { status: "submitted", at: 1_700_000_000_000, by: "u1" },
    { status: "contacted", at: 1_700_000_100_000, by: "u1", note: "Left a voicemail" },
  ],
  createdAt: 1,
  updatedAt: 2,
  mine: true,
  ...over,
});

describe("requests page", () => {
  const summary = (n: number): LogRow => ({
    _id: String(n) as LogRow["_id"],
    _creationTime: n,
    equipment: "Walk-in cooler",
    brand: "True",
    companyName: "Bay Cold Service",
    status: "submitted",
    urgency: "today",
    zip: "94122",
    updatedAt: 42,
  });
  const base = { more: false, loadingMore: false, loadMore: () => {}, onOpen: () => {} };

  test("lists a request summary, status chips and filters", () => {
    const markup = renderToStaticMarkup(
      <>
        <RequestFilters filter="open" onFilter={() => {}} />
        <RequestsList rows={[summary(1)]} filter="open" {...base} />
      </>,
    );
    const out = text(markup);
    expect(out).toContain("Walk-in cooler · True");
    expect(markup).toContain('data-status="submitted"');
    for (const label of ["Open", "All", "Submitted", "Contacted", "Scheduled", "Completed", "Cancelled"])
      expect(out).toContain(label);
  });

  test("a row counts from the day the request was made, not the day it last changed", () => {
    const made = new Date(2026, 11, 24).getTime();
    const row = { ...summary(1), _creationTime: made, updatedAt: Date.now() };
    const out = text(renderToStaticMarkup(<RequestsList rows={[row]} filter="open" {...base} />));
    expect(out).toContain("Bay Cold Service · Needed Dec 24");
  });

  test("only exhausted filters claim no matches; an unfinished empty page still offers Load more", () => {
    const empty = (filter: "open" | "all" | "completed", more = false) =>
      text(renderToStaticMarkup(<RequestsList rows={[]} filter={filter} {...base} more={more} />));
    expect(empty("all")).toContain("No service requests yet");
    expect(empty("open")).toContain("No open service requests");
    expect(empty("completed")).toContain("No service requests with this status");
    for (const filter of ["open", "all", "completed"] as const) {
      expect(empty(filter, true)).toContain("Load more");
      expect(empty(filter, true)).not.toContain("No ");
    }
  });

  test("Open reads exactly the unfinished status indexes; other tabs read only the chosen index", () => {
    expect(new Set(statusStreams("open"))).toEqual(
      new Set(SERVICE_REQUEST_STATUSES.filter((s) => !TERMINAL_STATUSES.includes(s))),
    );
    for (const status of [...SERVICE_REQUEST_STATUSES, "all"] as const) expect(statusStreams(status)).toEqual([status]);
  });

  test("each Open page is a chronological prefix across all statuses, including timestamp ties", () => {
    // All updatedAt values tie. One busy status has many more pages than its neighbors.
    const jobs = Array.from({ length: 246 }, (_, i) => summary(246 - i));
    const buckets = [
      jobs.filter((r) => r._creationTime % 7 > 1),
      jobs.filter((r) => r._creationTime % 7 === 1),
      jobs.filter((r) => r._creationTime % 7 === 0),
      [],
    ];
    const loaded = [3, 3, 3, 3];
    const prefixes: number[] = [];
    for (let turn = 0; turn < 20; turn++) {
      const streams: LogStream[] = buckets.map((rows, i) => ({
        data: rows.slice(0, loaded[i]),
        status: "success",
        canLoadMore: loaded[i] < rows.length,
        loadMore: (n) => {
          loaded[i] += n;
        },
      }));
      const merged = mergeLogPages(streams);
      if (merged.kind !== "ready") throw new Error("Expected ready");
      expect(merged.rows.map((r) => r._id)).toEqual(jobs.slice(0, merged.rows.length).map((r) => r._id));
      prefixes.push(merged.rows.length);
      if (!merged.more) break;
      merged.loadMore();
    }
    expect(prefixes.at(-1)).toBe(jobs.length);
    expect(prefixes.every((n, i) => i === 0 || n - prefixes[i - 1] >= 25 || n === jobs.length)).toBe(true);
  });

  test("loading, errors and partial empty pages do not appear as a complete Open log", () => {
    const stream: LogStream = { data: [summary(1)], status: "success", canLoadMore: false, loadMore: () => {} };
    expect(mergeLogPages([stream, { ...stream, data: undefined, status: "pending" }]).kind).toBe("loading");
    expect(mergeLogPages([stream, { ...stream, data: [], status: "error" }]).kind).toBe("error");
    let loads = 0;
    const partial = mergeLogPages([
      stream,
      {
        ...stream,
        data: [],
        canLoadMore: true,
        loadMore: () => {
          loads++;
        },
      },
    ]);
    expect(partial).toMatchObject({ kind: "ready", rows: [], more: true });
    if (partial.kind === "ready") partial.loadMore();
    expect(loads).toBe(1);
  });

  test("detail shows history, the honest not-sent line, and controls for the creator", () => {
    const markup = renderToStaticMarkup(<RequestDetail row={row({})} role="member" onUpdate={async () => {}} />);
    const out = text(markup);
    expect(out).toContain("Left a voicemail");
    expect(out).toContain("FES AI does not contact the Service Company. Call them directly to arrange service.");
    expect(out).toContain("Call Bay Cold Service");
    expect(markup).toContain('aria-label="New status"');
    expect(out).toContain("Cancel request");
    expect(out).not.toContain("\u2014");
  });

  test("another member sees no controls; an admin does; finished requests reopen for admins only", () => {
    const theirs = row({ mine: false });
    expect(nextStatuses(theirs, "member")).toEqual([]);
    expect(
      text(renderToStaticMarkup(<RequestDetail row={theirs} role="member" onUpdate={async () => {}} />)),
    ).toContain("Only the person who made this request or an admin can change it.");
    expect(nextStatuses(theirs, "admin")).toEqual(["contacted", "scheduled", "completed", "cancelled"]);
    expect(nextStatuses(row({ status: "completed" }), "member")).toEqual([]);
    expect(nextStatuses(row({ status: "completed", mine: false }), "owner")).toContain("submitted");
    expect(nextStatuses(row({}), "owner")).not.toContain("draft");
  });

  test("a creator whose request a teammate finished keeps the unsent note to copy and can't send it", () => {
    const stale = "Someone changed this request while you had it open. Nothing was saved.";
    const markup = renderToStaticMarkup(
      <LockedStatus status="completed" mine note="Tech is on the way" error={stale} />,
    );
    expect(text(markup)).toContain("This request is completed. Only an admin can reopen it.");
    expect(text(markup)).toContain("Your note wasn’t saved. Copy it if you still need it.");
    expect(markup).toMatch(/<textarea[^>]*aria-label="Unsent note"[^>]*readOnly/i);
    expect(markup).toContain("Tech is on the way");
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<select");
    // A member who never could change it sees the ownership rule, and no empty note box.
    const theirs = text(renderToStaticMarkup(<LockedStatus status="scheduled" mine={false} note="" error={null} />));
    expect(theirs).toContain("Only the person who made this request or an admin can change it.");
    expect(theirs).not.toContain("note");
  });
});
