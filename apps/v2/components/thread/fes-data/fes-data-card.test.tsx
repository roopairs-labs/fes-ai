// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import contract from "@whirl/backend/convex/fesData/contract/fes-data-contract.v1.json";
import { createMock } from "@whirl/backend/convex/fesData/contract/mock";
import type { FesDataToolName } from "@whirl/backend/convex/fesData/names";
import { buildSheet } from "@whirl/backend/convex/fesData/sheet";
import type { FesDataSheet } from "@whirl/backend/convex/fesData/sheet/types";

import { FES_DATA_RENDERERS } from "./renderers";

/* What a person sees for each kind of answer, drawn from the copied mock. */

const mock = createMock(contract);

function sheetFor(name: string): FesDataSheet {
  const found = contract.examples.find((item) => item.name === name)!;
  const tool = found.tool as FesDataToolName;
  const { status, body } = mock.call(tool, found.input);
  if (status !== 200) throw new Error(`${name} has no answer`);
  return buildSheet(tool, { kind: "found", output: body });
}

function render(phase: Record<string, unknown>): string {
  const node = FES_DATA_RENDERERS.fes_data!({
    phase: { kind: "fes_data", ...phase } as never,
    key: 0,
    animate: false,
    order: 0,
    messageTerminal: true,
  });
  return renderToStaticMarkup(<>{node}</>);
}

const text = (html: string): string =>
  html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

const shown = (name: string) => text(render({ sheet: sheetFor(name) }));

describe("a FES Data card", () => {
  test("confirmed: the value, its source and the day it was checked", () => {
    expect(shown("part-with-serial")).toMatch(/FQP-\d+.*Source: .+ Checked [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  });

  test("depends on: what on, and the question as written", () => {
    const out = shown("part-depends-on-serial");
    expect(out).toContain("Depends on the serial number");
    expect(out).toContain("What is the serial number?");
    expect(out).not.toContain("FQP-");
  });

  test("unknown: says so and why", () => {
    const out = shown("part-status-unknown");
    expect(out).toContain("Not known");
    expect(out).toContain("The parts list doesn't say whether it is still supplied.");
  });

  const offers = (staleAfter: string): string => {
    const sheet = sheetFor("offers-current-and-stale");
    sheet.offers = [{ ...sheet.offers[0]!, staleAfter }];
    return text(render({ sheet }));
  };

  test("a current price carries its source and date", () => {
    const out = offers("2999-01-01T00:00:00Z");
    expect(out).toContain("$41.50 each (list price)");
    expect(out).toContain("Checked Dec 14, 2026");
    expect(out).not.toContain("may have changed");
  });

  test("a price past its time is never shown as current", () => {
    const out = offers("2000-01-01T00:00:00Z");
    expect(out).toContain("Price on Dec 14, 2026: $41.50 each (list price). It may have changed.");
    expect(out).toContain("Stock on Dec 14, 2026: In stock. It may have changed.");
    expect(out).not.toMatch(/ Price Source| Stock Source/);
  });

  test("a question no lookup can settle lists what each option means", () => {
    const card = shown("part-spec-depends");
    expect(card).toContain("Is the label on the motor white or yellow?");
    expect(card).toMatch(/White label.*0\.4 A.*Yellow label.*0\.7 A/);
  });

  test("a current offer says the day it was seen", () => {
    const sheet = sheetFor("offers-current-and-stale");
    const card = text(render({ sheet: { ...sheet, offers: [{ ...sheet.offers[0]!, staleAfter: "2999-01-01T00:00:00Z" }] } }));
    expect(card).toContain("Seen Dec 14, 2026.");
    expect(card).not.toContain("may have changed");
  });

  test("an old offer with no figure still says when it was seen", () => {
    const sheet = sheetFor("offers-price-break");
    expect(text(render({ sheet }))).toContain("Seen Dec 14, 2026. It may have changed since.");
  });

  test("an offer that was already old says when it was seen", () => {
    expect(shown("offers-current-and-stale")).toContain("Price on Aug 2, 2026: $36.00");
  });

  test("streaming shows a skeleton, and a failure says the data isn't available", () => {
    expect(render({ pending: true })).toContain('aria-busy="true"');
    expect(text(render({ error: "FES Data isn't available right now." }))).toContain("FES Data isn't available right now.");
  });

  test("markup in the service's text stays text", () => {
    const sheet = sheetFor("part-status-unknown");
    sheet.heading = '<img src="https://elsewhere.test/x.png">';
    expect(render({ sheet })).not.toContain("<img");
  });
});
