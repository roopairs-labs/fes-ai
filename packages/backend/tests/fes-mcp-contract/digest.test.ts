import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { createFesClient } from "../../convex/fes/client";
import type { FesToolName } from "../../convex/fes/schemas";
import { createFesTools, type FesPhaseWrite } from "../../convex/fes/tools";
import { recorded, recordedCalls, type RecordedCall } from "./contract";

/* What the model reads, and what the card says, when the directory gives the
   answers we recorded. */

function recordedCall(tool: FesToolName, { error = false } = {}): RecordedCall {
  const call = recordedCalls.find(
    (entry) => entry.tool === tool && Boolean(entry.result.isError) === error,
  );
  if (!call) throw new Error(`No recorded ${tool} call`);
  return call;
}

/** The recorded answer with some of its fields changed. */
function answering(call: RecordedCall, fields: Record<string, unknown>): RecordedCall {
  const structuredContent = { ...call.result.structuredContent, ...fields };
  return { ...call, response: { ...call.response, result: { ...call.result, structuredContent } } };
}

/** Runs the chat tool the way the model calls it, against a recorded answer. */
async function run(call: RecordedCall): Promise<{ text: string; write: FesPhaseWrite }> {
  const writes: FesPhaseWrite[] = [];
  const server = (async (_url: string, init: RequestInit) => {
    const { id, method } = JSON.parse(String(init.body)) as { id?: number; method: string };
    if (id === undefined) return new Response(null, { status: 202 });
    const { response } = method === "initialize" ? recorded("initialize") : call;
    return Response.json({ ...response, id });
  }) as unknown as typeof fetch;
  const tools = createFesTools({
    client: createFesClient({ url: "https://fes.test/mcp/fes", fetch: server }),
    onPhase: async (write) => {
      writes.push(write);
    },
  });
  /* The model passes a flat zip where the directory takes `near`. Asking who
     sells a brand keeps the far companies in the answer. */
  const { near, ...args } = call.args as { near?: Record<string, unknown> };
  const asked = { ...args, ...near, ...(call.tool === "find_by_brand" ? { relation: "sells" } : {}) };
  const text = await tools[call.tool as FesToolName].execute!(asked, {
    toolCallId: "t",
    messages: [],
  } as never);
  return { text: text as string, write: writes[0] };
}

describe("what the model reads from a recorded answer", () => {
  test("a profile carries the phone, addresses and hours its card leaves out", async () => {
    const { text } = await run(recordedCall("get_company"));
    expect(text).toContain("714-630-3569");
    expect(text).toContain("48521 Warm Springs Blvd #313, Fremont, CA 94539");
    expect(text).toContain("M - F 7:00a - 4:00p (closed now)");
    expect(text).toContain("Hours not confirmed");
  });

  test("a profile says where the company is, what it does and every branch it has", async () => {
    const call = recordedCall("get_company");
    const { text } = await run(call);
    expect(text).toContain("Service Companies · Lathrop, CA");
    expect(text).toContain("Services commercial cooking equipment");
    expect(text).toContain("https://www.ustservice.com");
    const locations = call.result.structuredContent?.locations as { address: string }[];
    expect(locations.length).toBeGreaterThan(1);
    for (const { address } of locations) expect(text).toContain(address);
  });

  test.each(["nearby", "search_companies", "find_by_brand"] as const)(
    "%s marks the CFESA members, and only them",
    async (tool) => {
      const call = recordedCall(tool);
      const { text } = await run(call);
      const cards = call.result.structuredContent?.results as { slug: string; cfesa: boolean }[];
      expect(cards.length).toBeGreaterThan(0);
      for (const { slug, cfesa } of cards) {
        const row = text.split("\n").find((line) => line.includes(`(${slug})`)) ?? "";
        expect({ slug, marked: row.includes("CFESA member") }).toEqual({ slug, marked: cfesa });
      }
    },
  );

  test("a brand search says how many companies are behind each brand", async () => {
    const { text } = await run(recordedCall("list_brands"));
    expect(text).toContain(
      "Listed by Hobart: 0; Company says it services: 10; Reps: 3; Parts: 0; Dealers: 6",
    );
  });

  test("a profile never claims the side panel is open", async () => {
    const { text } = await run(recordedCall("get_company"));
    expect(text).not.toMatch(/panel is open/i);
    expect(text).not.toContain("phones included");
  });

  test("a list of companies doesn't promise hours on every card", async () => {
    const { text } = await run(recordedCall("nearby"));
    expect(text).toContain("The user sees this result as cards, phones included, and hours where they're on file.");
  });

  test("a brand page names every company with the slug a follow-up needs", async () => {
    const { text } = await run(recordedCall("get_brand"));
    for (const slug of ["bay-master-appliance-services", "premier-marketing-group", "alex-s-restaurant-equipment"]) {
      expect(text).toContain(`(${slug})`);
    }
    expect(text).toContain("Supreme Q Service");
    expect(text).toContain("Synergy Service");
  });

  test.each(["search_companies", "nearby", "find_by_brand", "get_company", "check_coverage", "get_brand"] as const)(
    "%s passes on what the directory could not answer",
    async (tool) => {
      const call = recordedCall(tool);
      const { text } = await run(call);
      const notes = call.result.structuredContent?.notes as string[];
      expect(notes.length).toBeGreaterThan(0);
      for (const note of notes) expect(text).toContain(note);
    },
  );
});

describe("an answer longer than the model needs", () => {
  test("a profile lists eight branches and counts the rest", async () => {
    const call = recordedCall("get_company");
    const [branch] = call.result.structuredContent?.locations as { address: string }[];
    const locations = Array.from({ length: 11 }, (_, i) => ({ ...branch, address: `${i + 1} Branch Street` }));
    const { text } = await run(answering(call, { locations }));
    expect(text).toContain("Locations (11):");
    expect(text).toContain("8 Branch Street");
    expect(text).not.toContain("9 Branch Street");
    expect(text).toContain("…and 3 more in the profile.");
  });

  test("a brand page names twenty companies in a list and counts the rest", async () => {
    const call = recordedCall("get_brand");
    const [dealer] = call.result.structuredContent?.dealers as { slug: string }[];
    const dealers = Array.from({ length: 25 }, (_, i) => ({ ...dealer, slug: `dealer-${i + 1}` }));
    const { text } = await run(answering(call, { dealers }));
    expect(text).toContain("(dealer-20)");
    expect(text).not.toContain("(dealer-21)");
    expect(text).toContain("; and 5 more");
  });

  test.each(["search_companies", "find_by_brand", "list_brands"] as const)(
    "%s says when there are more results, and only then",
    async (tool) => {
      const call = recordedCall(tool);
      const more = `More ${tool === "list_brands" ? "brands" : "companies"} match. Ask to narrow it down.`;
      expect((await run(answering(call, { hasMore: true }))).text).toContain(more);
      expect((await run(answering(call, { hasMore: false }))).text).not.toContain(more);
    },
  );
});

describe("a company the directory doesn't have", () => {
  beforeEach(() => {
    spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    mock.restore();
  });

  test("tells the model how to find the right one", async () => {
    const { text } = await run(recordedCall("get_company", { error: true }));
    expect(text).toContain("search_companies");
  });

  test("tells the person plainly, with no tool name and none of the server's wording", async () => {
    const { write } = await run(recordedCall("get_company", { error: true }));
    expect(write).toEqual({
      kind: "fes_company",
      toolCallId: "t",
      error: "No exact match for that company in FES Directory.",
    });
  });
});
