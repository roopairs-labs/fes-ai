// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { EMPTY_BRANDS, EMPTY_LISTINGS } from "@/components/thread/fes/empty-copy";
import { FES_STARTERS, HOME_HEADLINE, HOME_SUBLINE } from "@/lib/fes-starters";
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE } from "@/lib/seo";

const COPY = [
  HOME_HEADLINE,
  HOME_SUBLINE,
  DEFAULT_TITLE,
  DEFAULT_DESCRIPTION,
  EMPTY_LISTINGS,
  EMPTY_BRANDS,
  ...FES_STARTERS,
];

describe("home copy", () => {
  test("pitches FES AI as an AI for restaurant equipment", () => {
    expect(HOME_HEADLINE).toBe("Your AI for restaurant equipment.");
    expect(DEFAULT_TITLE).toBe("FES AI · Your AI for restaurant equipment");
    expect(DEFAULT_DESCRIPTION).toContain("your AI for restaurant equipment.");
  });

  test("six starters covering service, troubleshooting, warranty and parts", () => {
    expect(FES_STARTERS).toHaveLength(6);
    const all = FES_STARTERS.join(" | ");
    expect(all).toContain("My walk-in cooler is warm, what should I check?");
    expect(all).toMatch(/warranty/i);
    expect(all).toMatch(/thermostat|part/i);
    expect(all).toMatch(/repairs|services/i);
  });

  test("house style: no em dashes, Service Companies not shops", () => {
    for (const line of COPY) {
      expect(line).not.toContain("\u2014");
      expect(line).not.toMatch(/\bshops?\b|\btools?\b|price book/i);
    }
    expect(`${HOME_SUBLINE} ${DEFAULT_DESCRIPTION}`).toContain("Service Companies");
  });
});
