import { describe, expect, test } from "bun:test";
import { CONNECTORS, USER_AGENT, type ConnectorCacheStore } from "@fes/connectors";

import {
  fixtureTransport,
  type Route,
} from "../../connectors/test/fixture-transport";
import {
  canonicalBrand,
  createLocatorTool,
  labelFor,
  runLocator,
  summarizeLocatorForModel,
  type LocatorDeps,
  type LocatorPhaseWrite,
} from "../convex/fes/locator";
import { LOCATOR_LOOKUP_LIMIT_MS, LOCATOR_SOURCES, type SourceSwitch } from "../convex/fes/locatorConfig";
import {
  COVERAGE_NOT_CONFIRMED,
  HOURS_NOT_CONFIRMED,
  type LocatorInput,
} from "../convex/fes/locatorTypes";
import { phaseValidator } from "../convex/validators";
import { LOCATOR_SYSTEM_INSTRUCTION } from "../convex/prompts";

/* manufacturer_locator against the saved connector fixtures (ZIP 94122).
   Nothing here touches the network: the fixture transport throws on any
   request it has no file for. */

const SF_CFESA_MEMBER = {
  id: 9001,
  name: "Golden Gate Kitchen Service",
  permalink: "https://cfesa.com/directory/golden-gate-kitchen-service/",
  status: "publish",
  address: "1200 Irving St, San Francisco, CA 94122, USA",
  latitude: "37.7638",
  longitude: "-122.4700",
  phone: "(415) 555-0100",
  phone_2: "",
  website: "https://example.com",
};

/** CFESA's saved page has no Bay Area member, so tests add one. */
const cfesaWithSfMember: Route = (u) =>
  u.host === "cfesa.com" && u.pathname === "/wp-json/directorist/v1/listings"
    ? new Response(JSON.stringify(u.searchParams.get("page") === "1" ? [SF_CFESA_MEMBER] : []))
    : null;

const sfPlace: Route = (u) =>
  u.host === "api.zippopotam.us" && u.pathname === "/us/ca/san%20francisco"
    ? new Response(
        JSON.stringify({
          places: [{ "post code": "94122", latitude: "37.7593", longitude: "-122.4836" }],
        }),
      )
    : null;

function memoryStore(): ConnectorCacheStore & { data: Map<string, unknown>; sets: string[] } {
  const data = new Map<string, unknown>();
  const sets: string[] = [];
  return {
    data,
    sets,
    async get(key) {
      return data.has(key) ? structuredClone(data.get(key)) : undefined;
    },
    async set(key, value) {
      sets.push(key);
      data.set(key, structuredClone(value));
    },
  };
}

/** A fake clock and a host gate with the production rule (locatorStore.claimHostSend): a
 *  send is claimed only when max(2 s, the asked interval) has passed since the last one. */
function harness(options: {
  switches?: Record<string, SourceSwitch>;
  routes?: Route[];
  store?: ReturnType<typeof memoryStore>;
  signal?: AbortSignal;
  /** Let other work run during each sleep (for tests that race two asks). */
  yieldOnSleep?: boolean;
} = {}) {
  let clock = 1_000_000;
  const nextAt = new Map<string, number>();
  const sentAt: { host: string; at: number }[] = [];
  const { transport, seen } = fixtureTransport([...(options.routes ?? []), cfesaWithSfMember, sfPlace]);
  const store = options.store ?? memoryStore();
  const deps: LocatorDeps = {
    store,
    transport: async (url, init) => {
      sentAt.push({ host: new URL(url).host, at: clock });
      return transport(url, init);
    },
    claimHostSend: async (host, intervalMs) => {
      const last = nextAt.get(host);
      const due = last === undefined ? clock : last + Math.max(2_000, intervalMs);
      if (clock < due) return due - clock;
      nextAt.set(host, clock);
      return 0;
    },
    ...(options.signal ? { signal: options.signal } : {}),
    sleep: async (ms) => {
      clock += ms;
      if (options.yieldOnSleep) await new Promise((resolve) => setTimeout(resolve, 5));
    },
    now: () => clock,
    ...(options.switches ? { switches: options.switches } : {}),
  };
  return { deps, seen, store, sentAt };
}

const ALL_ON = Object.fromEntries(
  Object.keys(LOCATOR_SOURCES).map((id) => [id, { enabled: true, reason: "test" }]),
);

const TRUE_94122: LocatorInput = { brand: "True", zip: "94122" };

const RATIONAL_OFF: Record<string, SourceSwitch> = {
  ...LOCATOR_SOURCES,
  rational: { enabled: false, reason: "Off pending a terms check (terms unclear)." },
};

describe("source switches", () => {
  test("only sources whose terms were judged allowed are on by default", () => {
    const on = Object.entries(LOCATOR_SOURCES)
      .filter(([, s]) => s.enabled)
      .map(([id]) => id)
      .sort();
    expect(on).toEqual([
      "alto-shaam",
      "cfesa",
      "ice-o-matic",
      "jackson",
      "pitco",
      "rational",
      "southbend",
      "true-mfg",
    ]);
    for (const id of on) {
      expect(CONNECTORS.find((c) => c.id === id)?.terms.status).toBe("allowed");
    }
  });

  test("every connector has a switch, and every unclear one is off pending a terms check", () => {
    for (const connector of CONNECTORS) {
      const sw = LOCATOR_SOURCES[connector.id];
      expect(sw).toBeDefined();
      if (connector.terms.status === "unclear") {
        expect(sw!.enabled).toBe(false);
        expect(sw!.reason).toContain("pending a terms check");
      }
    }
  });

  test("a disabled brand source is never called and says why", async () => {
    const { deps, seen } = harness({ switches: RATIONAL_OFF });
    const out = await runLocator({ brand: "Rational", zip: "94122" }, deps);
    expect(seen.some((r) => r.url.host === "www.rational-online.com")).toBe(false);
    const rational = out.sources.find((s) => s.id === "rational");
    expect(rational?.status).toBe("disabled");
    expect(rational?.note).toContain("pending a terms check");
    expect(out.notes).toContain("Rational's own locator is off pending a terms check.");
    expect(out.results.every((r) => r.label === "Per CFESA")).toBe(true);
    expect(out.results.map((r) => r.name)).toEqual(["Golden Gate Kitchen Service"]);
  });

  test("a brand whose terms forbid reuse (Hobart) has no source: CFESA members and a plain note", async () => {
    const { deps, seen } = harness();
    const out = await runLocator({ brand: "Hobart", zip: "94122" }, deps);
    expect(out.notes[0]).toBe("No Hobart locator is connected yet.");
    expect(out.sources.map((s) => s.id)).toEqual(["cfesa"]);
    expect(seen.some((r) => r.url.host === "www.hobartcorp.com")).toBe(false);
  });

  test("each new manufacturer locator answers with its own Listed by label", async () => {
    const cases: Array<[string, string]> = [
      ["Alto-Shaam", "alto-shaam"],
      ["Pitco", "pitco"],
      ["Southbend", "southbend"],
      ["Rational", "rational"],
      ["Ice-O-Matic", "ice-o-matic"],
      ["Jackson", "jackson"],
    ];
    for (const [brand, id] of cases) {
      const out = await runLocator({ brand, zip: "94122", radiusMiles: 250, limit: 25 }, harness().deps);
      const rows = out.results.filter((r) => r.source === id);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.label === `Listed by ${brand}` && r.labelKind === "listed_by")).toBe(true);
      expect(out.sources.find((s) => s.id === id)?.status).toBe("ok");
    }
  });

  test("with every source off, nothing is fetched besides the ZIP lookup", async () => {
    const off = Object.fromEntries(
      Object.keys(LOCATOR_SOURCES).map((id) => [id, { enabled: false, reason: "Off pending a terms check." }]),
    );
    const { deps, seen } = harness({ switches: off });
    const out = await runLocator(TRUE_94122, deps);
    expect(out.results).toEqual([]);
    expect(new Set(seen.map((r) => r.url.host))).toEqual(new Set(["api.zippopotam.us"]));
    expect(out.sources.every((s) => s.status === "disabled")).toBe(true);
  });
});

describe("labels", () => {
  test("a manufacturer's own locator reads exactly Listed by <manufacturer>; CFESA reads Per CFESA", async () => {
    const { deps } = harness();
    const out = await runLocator(TRUE_94122, deps);
    const trueRows = out.results.filter((r) => r.source === "true-mfg");
    const cfesaRows = out.results.filter((r) => r.source === "cfesa");
    expect(trueRows.length).toBeGreaterThan(0);
    expect(trueRows.every((r) => r.label === "Listed by True" && r.labelKind === "listed_by")).toBe(true);
    expect(cfesaRows.map((r) => [r.label, r.labelKind])).toEqual([["Per CFESA", "per_cfesa"]]);
    // Manufacturer rows first, then CFESA, each nearest first.
    expect(out.results.at(-1)?.source).toBe("cfesa");
    const miles = trueRows.map((r) => r.miles);
    expect(miles).toEqual([...miles].sort((a, b) => a - b));
  });

  test("coverage and hours are never claimed", async () => {
    const { deps } = harness({ switches: ALL_ON });
    // Jackson publishes opening hours; they are still never shown as confirmed.
    const out = await runLocator({ brand: "Jackson", zip: "94122", radiusMiles: 250 }, deps);
    expect(out.results.filter((r) => r.source === "jackson").length).toBeGreaterThan(0);
    for (const row of out.results) {
      expect(row.coverage).toBe(COVERAGE_NOT_CONFIRMED);
      expect(row.hours).toBe(HOURS_NOT_CONFIRMED);
    }
  });

  test("the source's own detail moves out of the label", async () => {
    const { deps } = harness({ switches: ALL_ON });
    const out = await runLocator({ brand: "Alto-Shaam", zip: "94122", limit: 25 }, deps);
    const rows = out.results.filter((r) => r.source === "alto-shaam");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.label === "Listed by Alto-Shaam")).toBe(true);
    expect(rows.every((r) => r.detail !== null && !r.detail.includes("("))).toBe(true);
  });

  test("service agents only: Alto-Shaam's dealer and rep rows never show", async () => {
    const { deps } = harness({ switches: ALL_ON });
    const out = await runLocator({ brand: "Alto-Shaam", zip: "94122", limit: 25 }, deps);
    expect(out.results.some((r) => r.source === "alto-shaam")).toBe(true);
    expect(out.results.every((r) => r.kind === "service_agent")).toBe(true);
  });

  test("Listed by needs the row to come from that manufacturer's locator", () => {
    const trueMfg = CONNECTORS.find((c) => c.id === "true-mfg")!;
    const cfesa = CONNECTORS.find((c) => c.id === "cfesa")!;
    expect(labelFor(trueMfg, { source: "true-mfg", brands: ["True"] }).label).toBe("Listed by True");
    expect(labelFor(trueMfg, { source: "cfesa", brands: [] }).label).toBe("Per CFESA");
    expect(labelFor(cfesa, { source: "cfesa", brands: [] }).label).toBe("Per CFESA");
  });

  test("brand aliases resolve to the connector's spelling", async () => {
    const { deps } = harness();
    const out = await runLocator({ brand: "True Manufacturing", zip: "94122" }, deps);
    expect(out.brand).toBe("True");
    expect(out.results.some((r) => r.label === "Listed by True")).toBe(true);
  });
});

describe("map coordinates", () => {
  test("every row and the origin carry the source's lat and lng", async () => {
    const { deps } = harness();
    const out = await runLocator(TRUE_94122, deps);
    expect(out.results.length).toBeGreaterThan(0);
    for (const row of out.results) {
      expect(Number.isFinite(row.lat)).toBe(true);
      expect(Number.isFinite(row.lng)).toBe(true);
    }
    expect(Number.isFinite(out.origin.lat)).toBe(true);
    expect(Number.isFinite(out.origin.lng)).toBe(true);
  });
});

describe("cache", () => {
  test("a repeat ask within the TTL is served from the store with no requests", async () => {
    const store = memoryStore();
    const first = harness({ store });
    const a = await runLocator(TRUE_94122, first.deps);
    expect(a.cached).toBe(false);
    expect(store.sets.some((k) => k.startsWith("locator:v3:true:94122:"))).toBe(true);
    expect(store.sets).toContain("geo:zip:94122");
    expect(store.sets).toContain("conn:v2:cfesa:all");

    const second = harness({ store });
    const b = await runLocator(TRUE_94122, second.deps);
    expect(b.cached).toBe(true);
    expect(second.seen).toEqual([]);
    expect(b.results).toEqual(a.results);
  });

  test("a full list cached for one ZIP is reused for another ask", async () => {
    const store = memoryStore();
    await runLocator({ brand: "Hobart", zip: "94122" }, harness({ store }).deps);
    const again = harness({ store });
    await runLocator({ brand: "Hobart", zip: "94122", radiusMiles: 25 }, again.deps);
    expect(again.seen.some((r) => r.url.host === "cfesa.com")).toBe(false);
  });

  test("an answer with a failed source is not cached", async () => {
    const store = memoryStore();
    const broken: Route = (u) =>
      u.host === "www.truemfg.com" && u.pathname !== "/robots.txt"
        ? new Response("busy", { status: 503 })
        : null;
    const out = await runLocator(TRUE_94122, harness({ store, routes: [broken] }).deps);
    expect(out.sources.find((s) => s.id === "true-mfg")?.status).toBe("error");
    expect(out.notes.some((n) => n.includes("could not be reached"))).toBe(true);
    expect(store.sets.some((k) => k.startsWith("locator:"))).toBe(false);
  });
});

describe("politeness", () => {
  test("every request names FES AI in its User-Agent", async () => {
    const { deps, seen } = harness({ switches: ALL_ON });
    await runLocator({ brand: "Pitco", zip: "94122" }, deps);
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) expect(request.headers.get("user-agent")).toBe(USER_AGENT);
    expect(USER_AGENT).toContain("FES-AI");
  });

  test("requests to one host are at least 2 s apart", async () => {
    const { deps, sentAt } = harness({ switches: ALL_ON });
    await runLocator({ brand: "Pitco", zip: "94122" }, deps);
    const byHost = new Map<string, number[]>();
    for (const { host, at } of sentAt) byHost.set(host, [...(byHost.get(host) ?? []), at]);
    let checked = 0;
    for (const times of byHost.values()) {
      for (let i = 1; i < times.length; i++) {
        expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(2_000);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe("input", () => {
  test("a city and state resolves to a ZIP", async () => {
    const { deps } = harness();
    const out = await runLocator({ brand: "True", place: "San Francisco, CA" }, deps);
    expect(out.origin).toMatchObject({ label: "San Francisco, CA", zip: "94122" });
    expect(typeof out.origin.lat).toBe("number");
    expect(typeof out.origin.lng).toBe("number");
    expect(out.results.length).toBeGreaterThan(0);
  });

  test("bad or missing places are readable errors", async () => {
    const { deps } = harness();
    await expect(runLocator({ brand: "True" }, deps)).rejects.toThrow("Give a ZIP or a city and state");
    await expect(runLocator({ brand: "True", zip: "9412" }, deps)).rejects.toThrow("not a 5-digit US ZIP");
    await expect(runLocator({ brand: "True", place: "Fresno" }, deps)).rejects.toThrow("City, ST");
    await expect(runLocator({ brand: " ", zip: "94122" }, deps)).rejects.toThrow("Say which brand");
  });
});

describe("the tool", () => {
  async function call(tool: ReturnType<typeof createLocatorTool>, input: LocatorInput, id: string) {
    return (await tool.execute!(input, { toolCallId: id, messages: [] } as never)) as string;
  }

  test("a result fills its phase and the model gets a labeled digest", async () => {
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps: harness().deps, onPhase: async (w) => void writes.push(w) });
    const text = await call(tool, TRUE_94122, "call-1");
    expect(writes).toHaveLength(1);
    const write = writes[0]!;
    expect(write.kind).toBe("fes_locator");
    expect("result" in write && write.result.tool).toBe("manufacturer_locator");
    expect(text).toContain("Listed by True");
    expect(text).toContain("Per CFESA");
    expect(text).toContain("Not FES Directory listings");
    expect(text).toContain('"Listed by <manufacturer>"');
    expect(text).not.toContain("\u2014");
    // The message validator knows the phase kind the result is saved under.
    const kinds = phaseValidator.members.map((member) => member.fields.kind.value);
    expect(kinds).toContain("fes_locator");
  });

  test("a repeat in the same turn points at the first call", async () => {
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps: harness().deps, onPhase: async (w) => void writes.push(w) });
    await call(tool, TRUE_94122, "call-1");
    const text = await call(tool, { ...TRUE_94122 }, "call-2");
    expect(writes[1]).toEqual({ kind: "fes_locator", toolCallId: "call-2", duplicateOf: "call-1" });
    expect(text).toContain("Same lookup as call call-1");
  });

  test("a card that can't be saved fails its own call only, and the next ask looks again", async () => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => void unhandled.push(error);
    process.on("unhandledRejection", note);
    try {
      let saves = 0;
      const tool = createLocatorTool({
        deps: harness().deps,
        onPhase: async () => {
          saves += 1;
          if (saves <= 2) throw new Error("The card wasn't saved."); // The result, then the error in its place.
        },
      });
      await expect(call(tool, TRUE_94122, "call-1")).rejects.toThrow("The card wasn't saved.");
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(unhandled).toEqual([]);
      expect(await call(tool, TRUE_94122, "call-2")).toContain("Listed by True");
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("a bad input becomes a readable error phase", async () => {
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps: harness().deps, onPhase: async (w) => void writes.push(w) });
    const text = await call(tool, { brand: "True" }, "call-1");
    expect(writes[0]).toEqual({
      kind: "fes_locator",
      toolCallId: "call-1",
      error: "Give a ZIP or a city and state to search near.",
    });
    expect(text).toContain("Error: Give a ZIP");
  });

  test("the digest names each source's status", async () => {
    const out = await runLocator({ brand: "Rational", zip: "94122" }, harness({ switches: RATIONAL_OFF }).deps);
    const text = summarizeLocatorForModel(out);
    expect(text).toContain("Rational Service Partner locator");
    expect(text).toContain("off pending a terms check");
  });
});

describe("a lookup that runs out of time", () => {
  /** A site that never answers. It lets go when its request is stopped. */
  const silent = (host: string): Route => (u, init) =>
    u.host === host && u.pathname !== "/robots.txt"
      ? new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        })
      : null;

  async function lookup(options: Parameters<typeof harness>[0]) {
    const writes: LocatorPhaseWrite[] = [];
    const { deps } = harness(options);
    const tool = createLocatorTool({ deps, onPhase: async (w) => void writes.push(w), limitMs: 20 });
    const text = (await tool.execute!(TRUE_94122, { toolCallId: "call-1", messages: [] } as never)) as string;
    return { write: writes[0]!, text };
  }

  test("shows what the other sources found, and says which one is missing", async () => {
    const { write, text } = await lookup({ routes: [silent("www.truemfg.com")] });
    const output = "result" in write ? write.result.output : null;
    expect(output?.results.map((row) => row.name)).toEqual(["Golden Gate Kitchen Service"]);
    expect(output?.sources.map(({ id, status }) => [id, status])).toEqual([
      ["cfesa", "ok"],
      ["true-mfg", "error"],
    ]);
    expect(text).toContain("True's own locator could not be reached");
  });

  const answeredElsewhere = { ...memoryStore(), claim: async () => false };
  test.each([
    ["the place", { routes: [silent("api.zippopotam.us")] }],
    ["the same lookup in another chat", { store: answeredElsewhere, yieldOnSleep: true }],
  ])("says it took too long when it was still waiting for %s", async (_name, options) => {
    const { write, text } = await lookup(options);
    const message = "The manufacturer locators took too long to answer. Try again in a moment.";
    expect(write).toEqual({ kind: "fes_locator", toolCallId: "call-1", error: message });
    expect(text).toContain(message);
  });

  test("ends before the chat gives up on it, and before its leases run out", () => {
    expect(LOCATOR_LOOKUP_LIMIT_MS).toBeLessThanOrEqual(40_000); // The chat waits 45 s, a lease lasts 60 s.
  });
});

describe("a place that cannot be found", () => {
  const unknownPlace: Route = (u) =>
    u.host === "api.zippopotam.us" && u.pathname !== "/robots.txt" ? new Response("{}", { status: 404 }) : null;

  test("an unknown ZIP says so, instead of blaming the lookup", async () => {
    const { deps } = harness({ routes: [unknownPlace] });
    await expect(runLocator({ brand: "True", zip: "00000" }, deps)).rejects.toThrow(
      "ZIP 00000 could not be located. Check the number, or give a city and state.",
    );
  });

  test("an unknown city says so and offers the ZIP", async () => {
    const { deps } = harness({ routes: [unknownPlace] });
    await expect(runLocator({ brand: "True", place: "Nowhere, CA" }, deps)).rejects.toThrow(
      "Nowhere, CA could not be located. Check the spelling, or give a ZIP.",
    );
  });
});

describe("the CFESA note", () => {
  test("explains CFESA rows only when there are some", async () => {
    const nobodyNear: Route = (u) => (u.host === "cfesa.com" ? new Response("[]") : null);
    const some = await runLocator(TRUE_94122, harness().deps);
    expect(some.notes.join(" ")).toContain("CFESA rows are CFESA members");
    const none = await runLocator(TRUE_94122, harness({ routes: [nobodyNear] }).deps);
    expect(none.notes.join(" ")).not.toContain("CFESA rows are");
  });
});

describe("a source that could not be reached", () => {
  const LOOKUP_HOSTS = ["api.zippopotam.us", "cfesa.com"];
  /** Every maker's host turns us away, as Bullseye did for Pitco and Southbend on 2026-12-27. */
  const makersRefuse: Route = (u) =>
    LOOKUP_HOSTS.includes(u.host) ? null : new Response("Forbidden", { status: 403 });
  const cfesaDown: Route = (u) => (u.host === "cfesa.com" ? new Response("", { status: 500 }) : null);
  const cfesaEmpty: Route = (u) => (u.host === "cfesa.com" ? new Response("[]") : null);
  const makers = CONNECTORS.flatMap((c) => c.brands);

  test("the person reads which maker is missing and what to do instead; CFESA rows stay", async () => {
    expect(makers).toHaveLength(7);
    for (const maker of makers) {
      const out = await runLocator({ brand: maker, zip: "94122" }, harness({ routes: [makersRefuse] }).deps);
      expect(out.results.map((r) => r.name)).toEqual(["Golden Gate Kitchen Service"]);
      expect(out.notes[0]).toBe(
        `${maker}'s own locator could not be reached, so the companies it lists are not shown here. To find them, check ${maker}'s website or call ${maker}.`,
      );
    }
  });

  test("the model gets the missing locator's page to link", async () => {
    const out = await runLocator({ brand: "Pitco", zip: "94122" }, harness({ routes: [makersRefuse] }).deps);
    const text = summarizeLocatorForModel(out);
    expect(text).toContain(
      "Pitco ASAP service locator page: https://southbendnc.bullseyelocations.com/local/PitcoServiceLocator",
    );
    expect(text.split("</manufacturer_locator_data>")[1]).toContain("Say which one in one line and link its page");
    const answered = summarizeLocatorForModel(await runLocator(TRUE_94122, harness().deps));
    expect(answered).not.toContain("could not be reached");
    expect(answered).not.toContain(" page: ");
  });

  test("nothing found while a source is missing is not reported as no matches anywhere", async () => {
    const out = await runLocator(
      { brand: "Pitco", zip: "94122" },
      harness({ routes: [makersRefuse, cfesaEmpty] }).deps,
    );
    expect(out.results).toEqual([]);
    const text = summarizeLocatorForModel(out);
    expect(text).toContain("No matches in the sources that answered.");
    expect(text).not.toContain("No matches.");
  });

  test("a refused ZIP lookup is tried again by the next ask, since nothing can be answered without it", async () => {
    let refuse = true;
    const lookupRefuses: Route = (u) =>
      refuse && u.host === "api.zippopotam.us" ? new Response("Forbidden", { status: 403 }) : null;
    const { deps } = harness({ routes: [lookupRefuses] });
    await expect(runLocator(TRUE_94122, deps)).rejects.toThrow("The location lookup could not be reached.");
    refuse = false;
    expect((await runLocator(TRUE_94122, deps)).results.length).toBeGreaterThan(0);
  });

  test("a missing CFESA directory says so instead of explaining CFESA rows", async () => {
    const out = await runLocator(TRUE_94122, harness({ routes: [cfesaDown] }).deps);
    expect(out.results.length).toBeGreaterThan(0);
    expect(out.notes).toEqual([
      "CFESA member directory could not be reached, so its members are not shown here. Try again later, or look on cfesa.com.",
    ]);
  });
});

describe("system prompt", () => {
  test("directory first, connectors second, and say the source", () => {
    expect(LOCATOR_SYSTEM_INSTRUCTION).toContain("FES Directory first");
    expect(LOCATOR_SYSTEM_INSTRUCTION).toContain('"Listed by <manufacturer>"');
    expect(LOCATOR_SYSTEM_INSTRUCTION).toContain('"Per CFESA"');
    expect(LOCATOR_SYSTEM_INSTRUCTION).not.toContain("\u2014");
  });
});

describe("review findings", () => {
  async function call(tool: ReturnType<typeof createLocatorTool>, input: unknown, id: string, abortSignal?: AbortSignal) {
    return (await tool.execute!(input as LocatorInput, { toolCallId: id, messages: [], abortSignal } as never)) as string;
  }
  const trueRobots = (text: string): Route => (u) =>
    u.host === "www.truemfg.com" && u.pathname === "/robots.txt" ? new Response(text) : null;

  test("a robots.txt Crawl-delay of 10 s holds at send time through the shared gate", async () => {
    const { deps, sentAt } = harness({ routes: [trueRobots("User-agent: *\nCrawl-delay: 10")] });
    await runLocator(TRUE_94122, deps);
    const times = sentAt.filter((s) => s.host === "www.truemfg.com").map((s) => s.at);
    expect(times.length).toBe(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(10_000);
  });

  test("the next lookup reads no robots.txt again, and keeps to the first one's Crawl-delay", async () => {
    const store = memoryStore();
    const routes = [trueRobots("User-agent: *\nCrawl-delay: 10")];
    await runLocator(TRUE_94122, harness({ store, routes }).deps);
    const { deps, seen, sentAt } = harness({ store, routes });
    /* True was asked a moment ago, by the first lookup. */
    await deps.claimHostSend("www.truemfg.com", 0);
    const started = deps.now!();
    const out = await runLocator({ ...TRUE_94122, radiusMiles: 40 }, deps);
    expect(out.cached).toBe(false);
    expect(seen.map((r) => r.url.pathname)).not.toContain("/robots.txt");
    const asked = sentAt.filter((s) => s.host === "www.truemfg.com").map((s) => s.at - started);
    expect(asked).toEqual([10_000]);
  });

  test("a redirect off the source's origin is never followed", async () => {
    const redirect: Route = (u) =>
      u.host === "www.truemfg.com" && u.pathname === "/wp-admin/admin-ajax.php"
        ? new Response("", { status: 302, headers: { location: "https://elsewhere.test/rows.json" } })
        : null;
    const { deps, seen } = harness({ routes: [redirect] });
    const out = await runLocator(TRUE_94122, deps);
    expect(seen.some((r) => r.url.host === "elsewhere.test")).toBe(false);
    expect(out.sources.find((s) => s.id === "true-mfg")?.status).toBe("error");
  });

  test("Stop cancels: an aborted turn sends nothing and writes an error phase", async () => {
    const controller = new AbortController();
    controller.abort();
    const { deps, seen } = harness();
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps, onPhase: async (w) => void writes.push(w) });
    await call(tool, TRUE_94122, "call-1", controller.signal);
    expect(seen).toHaveLength(0);
    expect(writes[0] && "error" in writes[0]).toBe(true);
  });

  test("two cold asks at once load the answer once", async () => {
    const store = memoryStore() as ReturnType<typeof memoryStore> & { claim(key: string): Promise<boolean> };
    const leases = new Set<string>();
    store.claim = async (key) => {
      if (leases.has(key)) return false;
      leases.add(key);
      return true;
    };
    const a = harness({ store, yieldOnSleep: true });
    const b = harness({ store, yieldOnSleep: true });
    await Promise.all([runLocator(TRUE_94122, a.deps), runLocator(TRUE_94122, b.deps)]);
    const trueCalls = [...a.seen, ...b.seen].filter((r) => r.url.pathname === "/wp-admin/admin-ajax.php");
    expect(trueCalls).toHaveLength(1);
  });

  test("a cached answer still uses this ask's place label", async () => {
    const store = memoryStore();
    await runLocator({ brand: "True", place: "San Francisco, CA" }, harness({ store }).deps);
    const out = await runLocator(TRUE_94122, harness({ store }).deps);
    expect(out.cached).toBe(true);
    expect(out.origin.label).toBe("94122");
  });

  test("a cached answer's notes spell the brand the way this ask does", async () => {
    const store = memoryStore();
    const first = await runLocator({ brand: "VULCAN!", zip: "94122" }, harness({ store }).deps);
    const out = await runLocator({ brand: "Vulcan", zip: "94122" }, harness({ store }).deps);
    expect(out.cached).toBe(true);
    expect(out.notes[0]).toBe("No Vulcan locator is connected yet.");
    expect(out.notes.slice(1)).toEqual(first.notes.slice(1));
    expect(summarizeLocatorForModel(out)).not.toContain("VULCAN!");
  });

  test("brands that differ only in non-ASCII letters never share a cache entry", async () => {
    const store = memoryStore();
    await runLocator({ brand: "Ölto", zip: "94122" }, harness({ store }).deps);
    const out = await runLocator({ brand: "lto", zip: "94122" }, harness({ store }).deps);
    expect(out.cached).toBe(false);
    expect(out.brand).toBe("lto");
  });

  test("limit caps the whole answer, and a different limit is a different lookup", async () => {
    const out = await runLocator({ ...TRUE_94122, limit: 1 }, harness().deps);
    expect(out.results.length).toBeLessThanOrEqual(1);
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps: harness().deps, onPhase: async (w) => void writes.push(w) });
    await call(tool, TRUE_94122, "call-1");
    await call(tool, { ...TRUE_94122, limit: 3 }, "call-2");
    expect(writes[1] && "result" in writes[1]).toBe(true);
  });

  test("bad input types become an error phase, never a throw", async () => {
    const writes: LocatorPhaseWrite[] = [];
    const tool = createLocatorTool({ deps: harness().deps, onPhase: async (w) => void writes.push(w) });
    const text = await call(tool, { brand: "True", place: 12345 }, "call-1");
    expect(writes[0] && "error" in writes[0]).toBe(true);
    expect(text).toContain("Error:");
    expect(canonicalBrand("constructor", CONNECTORS)).toBe("constructor");
    expect(canonicalBrand("toString", CONNECTORS)).toBe("toString");
  });

  test("when every source fails the digest says the search could not be completed", async () => {
    const down: Route = (u) =>
      (u.host === "www.truemfg.com" || u.host === "cfesa.com") && u.pathname !== "/robots.txt"
        ? new Response("", { status: 500 })
        : null;
    const out = await runLocator(TRUE_94122, harness({ routes: [down] }).deps);
    expect(out.results).toHaveLength(0);
    const text = summarizeLocatorForModel(out);
    expect(text).toContain("could not be completed");
    expect(text).not.toContain("No matches.");
  });

  test("duplicate source rows collapse before the cap, and em dashes never reach a card", async () => {
    const twice: Route = (u) =>
      u.host === "cfesa.com" && u.pathname === "/wp-json/directorist/v1/listings"
        ? new Response(
            JSON.stringify(
              u.searchParams.get("page") === "1"
                ? [
                    { ...SF_CFESA_MEMBER, name: "Golden Gate \u2014 Kitchen Service" },
                    { ...SF_CFESA_MEMBER, id: 9002, name: "Golden Gate \u2014 Kitchen Service" },
                  ]
                : [],
            ),
          )
        : null;
    const out = await runLocator(TRUE_94122, harness({ routes: [twice] }).deps);
    const cfesaRows = out.results.filter((r) => r.source === "cfesa");
    expect(cfesaRows).toHaveLength(1);
    expect(new Set(out.results.map((r) => r.id)).size).toBe(out.results.length);
    expect(JSON.stringify(out.results)).not.toContain("\u2014");
  });
});
