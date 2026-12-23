import { describe, expect, test } from "bun:test";
import { PoliteHttp } from "../src/core/http";
import { parseZippopotamPlace, zippopotamPlaceGeocoder } from "../src/core/geocode";
import { createConnectorClient, type ConnectorCacheStore } from "../src/search";
import { cfesa } from "../src/connectors/cfesa";
import { fixtureTransport, noSleep } from "./fixture-transport";

function memoryStore(): ConnectorCacheStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (key) => data.get(key),
    set: async (key, value) => void data.set(key, JSON.parse(JSON.stringify(value))),
  };
}

describe("shared cache store", () => {
  test("a full list loaded once is served to a fresh client from the store", async () => {
    const store = memoryStore();
    const first = fixtureTransport();
    await createConnectorClient({ transport: first.transport, sleep: noSleep, store, connectors: [cfesa] }).search({ zip: "94122" });
    expect(store.data.has("cfesa:all")).toBe(true);

    const second = fixtureTransport();
    await createConnectorClient({ transport: second.transport, sleep: noSleep, store, connectors: [cfesa] }).search({ zip: "94122" });
    expect(second.seen.some((r) => r.url.host === "cfesa.com")).toBe(false);
  });

  test("a store that fails only costs a fetch", async () => {
    const broken: ConnectorCacheStore = {
      get: async () => {
        throw new Error("down");
      },
      set: async () => {
        throw new Error("down");
      },
    };
    const { transport } = fixtureTransport();
    const result = await createConnectorClient({ transport, sleep: noSleep, store: broken, connectors: [cfesa] }).search({ zip: "94122" });
    expect(result.sources).toEqual([{ source: "cfesa", status: "ok", count: 0 }]);
  });
});

describe("city lookup", () => {
  test("parses the first ZIP and point of a city", () => {
    expect(
      parseZippopotamPlace({
        places: [{ "post code": "93650", latitude: "36.8", longitude: "-119.8" }],
      }),
    ).toEqual({ zip: "93650", point: { lat: 36.8, lng: -119.8 } });
  });

  test("an unknown city is null, not an error", async () => {
    const { transport, seen } = fixtureTransport([
      (u) => (u.host === "api.zippopotam.us" && u.pathname !== "/robots.txt" ? new Response("{}", { status: 404 }) : null),
    ]);
    const http = new PoliteHttp({ transport, sleep: noSleep });
    expect(await zippopotamPlaceGeocoder(http)("Nowhere", "ZZ")).toBeNull();
    expect(seen.at(-1)?.url.pathname).toBe("/us/zz/nowhere");
  });
});
