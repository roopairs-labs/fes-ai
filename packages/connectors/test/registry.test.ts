import { describe, expect, test } from "bun:test";
import { ConnectorBlockedError } from "../src/core/errors";
import { BLOCKED_SOURCES, CONNECTORS, REGISTRY, getConnector } from "../src/registry";
import { createConnectorClient } from "../src/search";
import { fixtureTransport, noSleep } from "./fixture-transport";

describe("registry", () => {
  test("lists the sources whose terms or robots forbid automation as blocked, with a reason", () => {
    expect(BLOCKED_SOURCES.map((s) => s.id).sort()).toEqual(
      [
        "allpoints",
        "beverage-air",
        "cleveland",
        "delfield",
        "frymaster",
        "garland",
        "henny-penny",
        "hobart",
        "hoshizaki",
        "middleby-advantage",
        "parts-town",
        "scotsman",
        "traulsen",
        "vulcan",
        "webstaurantstore",
        "welbilt-kitchencare",
      ].sort(),
    );
    for (const source of BLOCKED_SOURCES) expect(source.terms.reason.length).toBeGreaterThan(10);
  });

  test("no parts retailer is ever a runnable source", () => {
    const retailers = ["parts-town", "partstown", "allpoints", "webstaurantstore"];
    for (const c of CONNECTORS) expect(retailers).not.toContain(c.id);
    expect(CONNECTORS.some((c) => /parts\s*town/i.test(`${c.name} ${c.homepage}`))).toBe(false);
  });

  test("every runnable connector names its locator page, not the site's front page", () => {
    for (const c of CONNECTORS) expect(`${c.id} ${new URL(c.homepage).pathname}`).not.toBe(`${c.id} /`);
  });

  test("every runnable connector records allowed or unclear terms", () => {
    for (const c of CONNECTORS) expect(["allowed", "unclear"]).toContain(c.terms.status);
    expect(new Set(REGISTRY.map((e) => e.id)).size).toBe(REGISTRY.length);
  });

  test.each(BLOCKED_SOURCES.map((s) => s.id))("%s refuses to run", async (id) => {
    expect(() => getConnector(id)).toThrow(ConnectorBlockedError);
    const { transport, seen } = fixtureTransport();
    const client = createConnectorClient({ transport, sleep: noSleep });
    await expect(client.run(id, { lat: 37.76, lng: -122.48 })).rejects.toBeInstanceOf(
      ConnectorBlockedError,
    );
    expect(seen).toHaveLength(0);
  });

  test("search never includes a blocked source", async () => {
    const { transport } = fixtureTransport();
    const result = await createConnectorClient({ transport, sleep: noSleep }).search({
      zip: "94122",
    });
    const blockedIds = new Set(BLOCKED_SOURCES.map((s) => s.id));
    expect(result.sources.some((s) => blockedIds.has(s.source))).toBe(false);
  });
});
