// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ChangesList } from "./audit-log-section";
import { ChangeLine, type Change } from "./change-line";

type Event = Change["event"];

const ANN = { userId: "ann", name: "Ann Lee" };
const CY = { userId: "cy", name: "Cy Ortiz" };
const EVE = "eve@acme.test";
const AT = Date.UTC(2026, 11, 27, 18, 30);

const change = (by: Change["by"], event: Event, id = "e1"): Change => ({ id: id as Change["id"], at: AT, by, event });
const words = (markup: string) => markup.replace(/<[^>]+>/g, "").replaceAll("’", "'");

/** The sentence, without the time under it. */
const said = (by: Change["by"], event: Event) =>
  words(renderToStaticMarkup(<ChangeLine change={change(by, event)} />).replace(/<time.*<\/time>/, ""));

describe("a line of the audit log", () => {
  test("says who did what to whom", () => {
    const lines: [Change["by"], Event, string][] = [
      [CY, { kind: "member_joined", ...CY, role: "member" }, "Cy Ortiz joined as a member"],
      [ANN, { kind: "member_joined", ...CY, role: "owner" }, "Ann Lee added Cy Ortiz as an owner"],
      [CY, { kind: "member_left", ...CY, role: "admin" }, "Cy Ortiz left"],
      [ANN, { kind: "member_removed", ...CY, role: "member" }, "Ann Lee removed Cy Ortiz"],
      [ANN, { kind: "role_changed", ...CY, from: "member", to: "admin" }, "Ann Lee changed Cy Ortiz's role from member to admin"],
      [ANN, { kind: "role_changed", ...ANN, from: "owner", to: "admin" }, "Ann Lee changed their own role from owner to admin"],
      [ANN, { kind: "invite_sent", email: EVE, role: "admin" }, "Ann Lee invited eve@acme.test as an admin"],
      [ANN, { kind: "invite_role_changed", email: EVE, from: "admin", to: "member" }, "Ann Lee changed the invite for eve@acme.test from admin to member"],
      [ANN, { kind: "invite_cancelled", email: EVE, role: "member" }, "Ann Lee cancelled the invite for eve@acme.test"],
      [ANN, { kind: "module_switched", ...CY, module: "requests", on: false }, "Ann Lee turned off Service requests for Cy Ortiz"],
      [ANN, { kind: "module_switched", ...CY, module: "orders", on: true }, "Ann Lee turned on Orders for Cy Ortiz"],
      [ANN, { kind: "workspace_renamed", from: "Acme HVAC", to: "Acme Cooling" }, "Ann Lee renamed the workspace from Acme HVAC to Acme Cooling"],
    ];
    expect(lines.map(([by, event]) => said(by, event))).toEqual(lines.map(([, , sentence]) => sentence));
  });

  test("names FES AI for what it did itself, with the reason someone is gone", () => {
    expect(said(null, { kind: "member_removed", ...CY, role: "member" })).toBe(
      "FES AI removed Cy Ortiz because their account was deleted",
    );
    expect(said(null, { kind: "role_changed", ...CY, from: "admin", to: "owner" })).toBe(
      "FES AI changed Cy Ortiz's role from admin to owner",
    );
  });

  test("says someone when there is no name for them", () => {
    expect(said({ userId: "ann", name: null }, { kind: "role_changed", userId: "cy", from: "member", to: "admin" })).toBe(
      "Someone changed Someone's role from member to admin",
    );
  });

  test("still reads in a tab from before a kind of change or a module was added", () => {
    expect(said(ANN, { kind: "plan_changed" } as never)).toBe("Ann Lee made a change");
    expect(said(ANN, { kind: "module_switched", ...CY, module: "invoices", on: true } as never)).toBe(
      "Ann Lee turned on a module for Cy Ortiz",
    );
  });

  test("has the exact time for a screen reader or a script", () => {
    const markup = renderToStaticMarkup(<ChangeLine change={change(CY, { kind: "member_left", ...CY, role: "member" })} />);
    expect(markup).toContain('dateTime="2026-12-27T18:30:00.000Z"');
  });
});

describe("the list of changes", () => {
  const left = change(CY, { kind: "member_left", ...CY, role: "member" });
  const list = (props: Partial<Parameters<typeof ChangesList>[0]> = {}) =>
    renderToStaticMarkup(<ChangesList changes={[left]} loadingMore={false} {...props} />);

  test("says so while there are none", () => {
    expect(words(list({ changes: [] }))).toBe("No changes yet. New people, role changes and invites will show up here.");
  });

  test("offers the older ones until there are no more", () => {
    expect(words(list())).not.toContain("Load more");
    expect(words(list({ onLoadMore: () => {} }))).toEndWith("Load more");
    const waiting = list({ onLoadMore: () => {}, loadingMore: true });
    expect(words(waiting)).toEndWith("Loading more…");
    expect(waiting).toContain("disabled");
  });
});
