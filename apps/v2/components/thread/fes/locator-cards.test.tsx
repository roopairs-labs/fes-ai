// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { LOCATOR_FIXTURES } from "@/test/fixtures/fes-locator";
import { fesCompletedLabel, fesPhaseAction } from "@/lib/fes-activity";
import { sourceLines } from "./locator-results";
import { FES_RENDERERS } from "./renderers";

/* manufacturer_locator cards, rendered through the same registry the thread
   uses: the exact source labels, the "not confirmed" lines, and no profile
   button for a company that is not in FES Directory. */

function html(id: string): string {
  const fixture = LOCATOR_FIXTURES.find((entry) => entry.id === id);
  if (!fixture) throw new Error(`no fixture ${id}`);
  const node = FES_RENDERERS.fes_locator({
    phase: fixture.phase,
    key: 0,
    animate: false,
    order: 0,
    messageTerminal: true,
  });
  return renderToStaticMarkup(<>{node}</>);
}

const render = (id: string) => text(html(id));

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

describe("locator cards", () => {
  for (const fixture of LOCATOR_FIXTURES) {
    test(`${fixture.label} renders, with no em dash and no authorization claim`, () => {
      expect(html(fixture.id).length).toBeGreaterThan(40);
      const out = render(fixture.id);
      expect(out).not.toContain("\u2014");
      expect(out).not.toMatch(/\bverified\b|\bauthorized\b/i);
    });
  }

  test("labels say exactly who listed each Service Company", () => {
    const out = render("locator-mixed");
    expect(out).toContain("Listed by True");
    expect(out).toContain("Per CFESA");
    expect(out).not.toContain("Listed by CFESA");
    expect(out).toContain("2 Service Companies");
    expect(out).toContain("not FES Directory");
  });

  test("every row says coverage and hours are not confirmed", () => {
    const out = render("locator-mixed");
    expect(out.match(/Coverage not confirmed/g)?.length).toBe(2);
    expect(out.match(/Hours not confirmed/g)?.length).toBe(2);
  });

  test("rows link to the source page, never to a directory profile", () => {
    const markup = html("locator-mixed");
    expect(markup).toContain('href="https://www.truemfg.com/service-locator/"');
    expect(markup).toContain("View source");
    expect(markup).not.toContain("Open profile");
    expect(markup).toContain('href="tel:4155550123"');
  });

  test("rows use the short list look: numbered, hours in the meta line", () => {
    const markup = html("locator-mixed");
    expect(markup).toContain('data-slug="true-mfg:sunset refrigeration:1 main st"');
    expect(render("locator-mixed")).toContain("1 Main St, San Francisco, CA 94122 · 2.4 mi · Hours not confirmed");
  });

  test("rows without coordinates say Location not mapped and offer no map", () => {
    const out = render("locator-mixed");
    expect(out.match(/Location not mapped/g)?.length).toBe(2);
    expect(out).not.toContain(" Map ");
  });

  test("rows with coordinates offer the map; the rest still say Location not mapped", () => {
    const out = render("locator-bay-area");
    expect(out).toContain(" Map ");
    expect(out).toContain("8 Service Companies");
    expect(out.match(/Location not mapped/g)?.length).toBe(1);
  });

  test("a source that is off says so", () => {
    const out = render("locator-off");
    expect(out).toContain("Off pending a terms check: Hobart Find Service.");
    expect(out).toContain("Hobart's own locator is off pending a terms check.");
  });

  test("empty and failed states read plainly", () => {
    const out = render("locator-empty");
    expect(out).toContain("No Service Companies found in these locators.");
    expect(out).toContain("Couldn't reach: True service locator.");
    expect(render("locator-error")).toContain("Give a ZIP or a city and state");
  });

  test("which locators were checked sits behind Details, unless nobody was found", () => {
    const found = html("locator-mixed");
    const inside = /<\/summary>([\s\S]*?)<\/details>/.exec(found)?.[1] ?? "";
    expect(text(inside).trim()).toBe("Checked: True service locator (1), CFESA member directory (1).");
    const inView = text(found.replace(inside, ""));
    expect(inView).toContain("Call first to confirm their hours and that they cover your area. Details");
    expect(inView).toContain("CFESA does not say which brands they service.");

    expect(html("locator-empty")).not.toContain("<details");
    expect(render("locator-empty")).not.toContain("Call first");
  });

  test("source lines group by outcome", () => {
    expect(
      sourceLines([
        { id: "a", name: "A", status: "ok", count: 2, note: null },
        { id: "b", name: "B", status: "disabled", count: 0, note: "off" },
        { id: "c", name: "C", status: "skipped", count: 0, note: "needs a ZIP" },
      ]),
    ).toEqual(["Checked: A (2).", "Off pending a terms check: B."]);
  });

  test("activity line copy", () => {
    expect(fesPhaseAction("fes_locator")).toBe("Checking manufacturer locators");
    expect(fesCompletedLabel("fes_locator", false)).toBe("Checked manufacturer locators");
    expect(fesCompletedLabel("fes_locator", true)).toBe("Couldn't check the manufacturer locators");
    expect(fesCompletedLabel("fes_listings", true)).toBe("Couldn't reach FES Directory");
  });
});
