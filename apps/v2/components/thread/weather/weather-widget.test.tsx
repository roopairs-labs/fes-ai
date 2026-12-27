// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { renderToStaticMarkup } from "react-dom/server";

import type { MessagePhase } from "@/lib/messages";
import { WeatherWidget } from "./weather-widget";

const client = new ConvexReactClient("https://weather-test.convex.cloud");
beforeAll(() => {
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: {} });
});
afterAll(() => {
  Reflect.deleteProperty(navigator, "geolocation");
});

/** The words on a card with these facts, top to bottom. */
function card(facts: Partial<MessagePhase>) {
  const phase = { kind: "weather", temp: 71, code: 0, tempUnit: "F", ...facts } as MessagePhase;
  return renderToStaticMarkup(
    <ConvexProvider client={client}>
      <WeatherWidget phase={phase} animate={false} />
    </ConvexProvider>,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

describe("the weather card says which place it shows", () => {
  test("a timezone's city can be swapped for the exact location", () => {
    expect(card({ place: "Los Angeles, United States", approximate: true })).toContain(
      "Los Angeles, United States Use exact location",
    );
  });

  test("the saved exact location is called that, and can be updated", () => {
    expect(card({ approximate: false })).toContain("Your saved location Update location");
  });

  test("a place asked for by name offers neither", () => {
    const words = card({ place: "Denver, United States", approximate: false });
    expect(words).toContain("Denver, United States Now");
    expect(words).not.toContain("location");
  });
});
