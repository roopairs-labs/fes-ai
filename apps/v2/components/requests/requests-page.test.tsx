// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { filterRequests, nextStatuses, ownedId, RequestDetail, RequestsList, type RequestRow } from "./requests-parts";

const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const row = (over: Partial<RequestRow>): RequestRow => ({
  _id: "r1",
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
  const rows = [row({}), row({ _id: "r2", status: "completed", equipment: "Fryer" })];

  test("lists requests with status chips and filters, open by default", () => {
    const markup = renderToStaticMarkup(<RequestsList rows={rows} filter="open" onFilter={() => {}} onOpen={() => {}} />);
    const out = text(markup);
    expect(out).toContain("Walk-in cooler · True");
    expect(out).not.toContain("Fryer");
    expect(markup).toContain('data-status="submitted"');
    for (const label of ["Open", "All", "Submitted", "Contacted", "Scheduled", "Completed", "Cancelled"]) {
      expect(out).toContain(label);
    }
    expect(filterRequests(rows, "all")).toHaveLength(2);
    expect(filterRequests(rows, "completed").map((r) => r._id)).toEqual(["r2"]);
  });

  test("empty state points to the Request service button", () => {
    const out = text(renderToStaticMarkup(<RequestsList rows={[]} filter="open" onFilter={() => {}} onOpen={() => {}} />));
    expect(out).toContain("No service requests yet");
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
    expect(text(renderToStaticMarkup(<RequestDetail row={theirs} role="member" onUpdate={async () => {}} />))).toContain(
      "Only the person who made this request or an admin can change it.",
    );
    expect(nextStatuses(theirs, "admin")).toEqual(["contacted", "scheduled", "completed", "cancelled"]);
    expect(nextStatuses(row({ status: "completed" }), "member")).toEqual([]);
    expect(nextStatuses(row({ status: "completed", mine: false }), "owner")).toContain("submitted");
    expect(nextStatuses(row({}), "owner")).not.toContain("draft");
  });
});

describe("an opened request on a shared tablet", () => {
  const opened = { id: "r1", owner: "w:ann@acme.com" };
  test("stays open for the person and workspace that opened it", () => {
    expect(ownedId(opened, "w:ann@acme.com")).toBe("r1");
  });
  test("is forgotten on sign-out, a new person, or a workspace switch", () => {
    expect(ownedId(opened, null)).toBeNull();
    expect(ownedId(opened, "w:ben@acme.com")).toBeNull();
    expect(ownedId(opened, "w2:ann@acme.com")).toBeNull();
    expect(ownedId(null, "w:ann@acme.com")).toBeNull();
  });
});
