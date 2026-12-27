/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { LocatorOutput } from "../fes/locatorTypes";
import type { FesPhaseKind } from "../fes/kinds";
import { checkCoverageOutput, compareCompaniesOutput, getCompanyOutput, nearbyOutput, searchCompaniesOutput } from "../fes/schemas";
import schema from "../schema";
import { appendUserTurn } from "../turns";

/* "Compare the first two", "what about the third one?": the cards are on
   screen, the reply names only its picks, and the next turn has to know the
   rest. Driven through the mutation that saves a card and the query that
   builds the next turn. */

const modules = import.meta.glob("/convex/**/*.ts");
const userId = "alice";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const company = (slug: string, name: string, miles: number) => ({ slug, name, miles, types: ["Service Companies"], place: "Fremont, CA", phone: "555-0100" });

/** A saved `nearby` answer, as the tool stores it. */
const nearby = (zip: string, ...results: ReturnType<typeof company>[]) => ({
  tool: "nearby",
  input: { zip },
  output: nearbyOutput.parse({ origin: { label: `ZIP ${zip}`, lat: 37.5, lng: -121.9 }, results }),
});

/** A saved check on whether one company covers a ZIP. */
const coverage = (slug: string, state: "covered" | "unknown") => ({
  tool: "check_coverage",
  input: { slug, zip: "94539" },
  output: checkCoverageOutput.parse({ coverage: { state, reason: "Coverage not confirmed" } }),
});

const locator: LocatorOutput = {
  brand: "Rational",
  origin: { label: "94122", zip: "94122" },
  radiusMiles: 50,
  results: [
    {
      id: "1", name: "Harbor Kitchen Service", address: "12 Pier Rd, Oakland, CA", miles: 9, phone: "555-0101", website: null,
      sourceUrl: "https://www.rational-online.com", source: "rational", sourceName: "Rational Service Partner locator",
      label: "Listed by Rational", labelKind: "listed_by", detail: null, kind: "service",
      coverage: "Coverage not confirmed", hours: "Hours not confirmed", seenAt: "2026-12-23",
    },
  ],
  sources: [{ id: "rational", name: "Rational Service Partner locator", status: "ok", count: 1, note: null }],
  notes: [],
  cached: false,
  fetchedAt: "2026-12-23T00:00:00Z",
};

async function openChat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId, title: "Walk-in", createdAt: Date.now(), updatedAt: Date.now() }),
  );

  const ask = async (content: string) => {
    vi.setSystemTime(Date.now() + 1000);
    const turn = await t.run((ctx) =>
      appendUserTurn(ctx, {
        threadId,
        userId,
        content,
        attachments: undefined,
        mentions: undefined,
        skillMentions: undefined,
        options: { thinking: false, search: false, model: "Auto" },
        model: "Auto",
        userName: undefined,
        now: Date.now(),
      }),
    );
    const { messages } = await t.query(internal.inference.getRequestForStream, { streamId: turn.streamId as never, userId });
    return { ...turn, sees: JSON.stringify(messages) };
  };

  const answer = async (assistantId: Id<"messages">, content: string, cards: { kind: FesPhaseKind; fes: unknown }[]) => {
    for (const [i, card] of cards.entries()) {
      await t.mutation(internal.fes.phases.finalize, { assistantId, toolCallId: `call-${i}`, ...card });
    }
    await t.run((ctx) => ctx.db.patch(assistantId, { content }));
    await t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });
  };

  return { ask, answer };
}

describe("a follow-up about the cards", () => {
  test("knows every company, in the order on screen, not only the ones the reply named", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Service Companies near 94539");
    const cards = [company("bay-one", "Bay One", 3.4), company("cal-two", "Cal Two", 10.7), company("east-three", "East Three", 12.8)];
    await answer(assistantId, "Call Bay One first.", [{ kind: "fes_listings", fes: nearby("94539", ...cards) }]);

    const { sees } = await ask("What about the third one?");

    const places = ["bay-one", "cal-two", "east-three"].map((slug) => sees.indexOf(slug));
    expect(places.every((at) => at >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  test("knows the addresses on a manufacturer's list", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Rational service partners near 94122");
    const fes = { tool: "manufacturer_locator", input: { brand: "Rational", zip: "94122" }, output: locator };
    await answer(assistantId, "Call Harbor Kitchen Service.", [{ kind: "fes_locator", fes }]);

    expect((await ask("Where is it?")).sees).toContain("12 Pier Rd, Oakland, CA");
  });

  test("knows which company each coverage check and comparison was about", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Do Bay One and Cal Two come out here?");
    const output = compareCompaniesOutput.parse({
      companies: [{ slug: "east-three", name: "East Three" }, { slug: "west-four", name: "West Four" }],
      rows: [{ field: "distance", values: ["3.4 mi", "14.5 mi"] }],
    });
    await answer(assistantId, "One of them does.", [
      { kind: "fes_coverage", fes: coverage("bay-one", "covered") },
      { kind: "fes_coverage", fes: coverage("cal-two", "unknown") },
      { kind: "fes_compare", fes: { tool: "compare_companies", input: { slugs: ["east-three", "west-four"] }, output } },
    ]);

    const { sees } = await ask("Which one was it?");

    const facts = ["bay-one", "Coverage: covered", "cal-two", "Coverage: unknown", "east-three", "west-four", "14.5 mi"];
    const places = facts.map((fact) => sees.indexOf(fact));
    expect(places.every((at) => at >= 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  test("reads the published hours hours later, not who was open back then", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Is United Service open? And how do they compare with Bay One?");
    const comparison = compareCompaniesOutput.parse({
      companies: [{ slug: "united-service", name: "United Service" }, { slug: "bay-one", name: "Bay One" }],
      rows: [{ field: "hours", values: ["M - F 7:00a - 4:00p (now closed)", "M - F 6:00a - 9:00p (now open)"] }],
    });
    const evidence = { label: "Company website", assertedBy: "company_says" };
    const profile = getCompanyOutput.parse({
      company: { slug: "united-service", name: "United Service" },
      locations: [{ id: "1", kind: "branch", hours: { state: "as_published", text: "M - F 7:00a - 4:00p", openNow: "closed", evidence } }],
    });
    await answer(assistantId, "They open at 7.", [
      { kind: "fes_compare", fes: { tool: "compare_companies", input: { slugs: ["united-service", "bay-one"] }, output: comparison } },
      { kind: "fes_company", fes: { tool: "get_company", input: { slug: "united-service" }, output: profile } },
    ]);

    const { sees } = await ask("Are they open?");

    expect(sees).toContain("hours: M - F 7:00a - 4:00p | M - F 6:00a - 9:00p");
    expect(sees).not.toMatch(/now (open|closed)|(open|closed) now/);
  });

  test("says that who was open may have changed, when the search was for who is open", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Who near 94539 is open now?");
    const output = searchCompaniesOutput.parse({ results: [company("bay-one", "Bay One", 3.4)] });
    await answer(assistantId, "Call Bay One.", [
      { kind: "fes_listings", fes: { tool: "search_companies", input: { zip: "94539", openNow: true }, output } },
      { kind: "fes_listings", fes: nearby("94539", company("cal-two", "Cal Two", 10.7)) },
    ]);

    const { sees } = await ask("Is the first one open?");

    expect(sees.match(/Who was open may have changed since/g)).toHaveLength(1);
    expect(sees.indexOf("may have changed since")).toBeLessThan(sees.indexOf("Bay One (bay-one)"));
  });

  test("keeps a list when the same reply went on to check its companies", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Who near 94539 comes out here?");
    const slugs = ["one", "two", "three", "four", "five", "six", "seven"];
    await answer(assistantId, "Call the first one.", [
      { kind: "fes_listings", fes: nearby("94539", ...slugs.map((slug) => company(slug, slug, 1)), company("bay-eight", "Bay Eight", 9)) },
      ...slugs.map((slug) => ({ kind: "fes_coverage" as const, fes: coverage(slug, "unknown") })),
    ]);

    const { sees } = await ask("What about the eighth one?");

    expect(sees).toContain("Bay Eight");
    expect(sees.match(/Coverage: unknown/g)).toHaveLength(6);
    expect(sees).toMatch(/check_coverage[^.]*one[^.]*for the reply above\. The results are no longer listed here/);
  });

  test("keeps the last three lists, and says what the older ones looked up", async () => {
    const { ask, answer } = await openChat();
    for (const zip of ["94501", "94502", "94503", "94504"]) {
      const { assistantId } = await ask(`Service Companies near ${zip}`);
      await answer(assistantId, "Done.", [{ kind: "fes_listings", fes: nearby(zip, company(`only-${zip}`, `Only ${zip}`, 1)) }]);
    }

    const { sees } = await ask("Compare those");

    expect(sees).not.toContain("only-94501");
    expect(sees).toMatch(/nearby[^.]*94501[^.]*/);
    for (const zip of ["94502", "94503", "94504"]) expect(sees).toContain(`only-${zip}`);
  });

  test("still answers when a saved card can't be read", async () => {
    const { ask, answer } = await openChat();
    const { assistantId } = await ask("Service Companies near 94539");
    await answer(assistantId, "Call Bay One first.", [{ kind: "fes_listings", fes: { tool: "nearby", input: { zip: "94539" }, output: {} } }]);

    expect((await ask("And the second one?")).sees).toContain("And the second one?");
  });
});
