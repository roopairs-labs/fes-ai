import { describe, expect, test } from "bun:test";

import { PARTS_SKILL } from "../convex/builtinSkills/warrantyAndParts";
import { createFesClient } from "../convex/fes/client";
import { localServiceRoute } from "../convex/fes/serviceSearch";
import { summarizeForModel } from "../convex/fes/summary";
import { createFesTools, type FesPhaseWrite } from "../convex/fes/tools";
import { buildSystemPrompt } from "../convex/prompts";
import { openApp, scripted, streamed } from "./answer-quality/chat";

const gasket = "I need a replacement door gasket for a True T-49 refrigerator. Compare my options.";
const repair = "Who repairs True refrigerators near 94538?";

function openRoutingApp() {
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")!;
  const app = openApp();
  return {
    ask: app.ask,
    close() {
      app.close();
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    },
  };
}

describe("parts and service routing", () => {
  test("a named product search is the first model step, including after a service question", async () => {
    const app = openRoutingApp();
    const firstChoices: unknown[] = [];
    try {
      const answer = await app.ask(
        { ask: gasket, before: [{ ask: repair, calls: [], reply: "Here are service companies near 94538." }] },
        async (request) => {
          const called = request.messages.some(({ tool_calls }) => tool_calls?.length);
          if (called) return streamed("Match the part number before buying.");
          const { tool_choice } = request as typeof request & { tool_choice?: unknown };
          firstChoices.push(tool_choice);
          return streamed({ tool: "search_stores", args: { product: "True T-49 refrigerator door gasket" } });
        },
      );
      expect(firstChoices).toEqual([{ type: "function", function: { name: "search_stores" } }]);
      expect(answer.saved).toEqual([expect.objectContaining({
        tool: "search_stores",
        output: expect.objectContaining({ status: "searched" }),
      })]);
    } finally {
      app.close();
    }
  });

  test("installation after parts forces a company lookup, not a store search", async () => {
    const app = openRoutingApp();
    const routing: unknown[] = [];
    const instructions: string[] = [];
    try {
      const answer = await app.ask(
        { ask: "Who can install it near 94538?", before: [{ ask: gasket, calls: [], reply: "Here are the gasket options." }] },
        async (request) => {
          routing.push((request as typeof request & { tool_choice?: unknown }).tool_choice);
          instructions.push(JSON.stringify(request.messages.find(({ role }) => role === "system")?.content));
          return scripted({ reply: "Look for a service company near 94538." })(request, {});
        },
      );
      expect(routing).toEqual([{ type: "function", function: { name: "find_by_brand" } }]);
      expect(instructions[0]).toContain("ZIP 94538 is already known for this service request.");
      expect(answer.saved).toEqual([]);
    } finally {
      app.close();
    }
  });

  test("an installer lookup does not carry a prior brand into an unrelated equipment request", () => {
    expect(localServiceRoute([gasket, "Who repairs commercial refrigerators near 94538?"])).toBeNull();
    expect(localServiceRoute([gasket, "Who can install it near 94538? Smoke is coming out."])).toBeNull();
    expect(localServiceRoute([gasket, "Who can install it near 94538 or 94103?"])).toBeNull();
    expect(localServiceRoute([gasket, "Who can install it near 00000?"])).toBeNull();
    expect(localServiceRoute([gasket, "Who repairs only under True warranty near 94538?"])).toBeNull();
    expect(localServiceRoute([gasket, "Who can install it near 94538?"])).toEqual({ brand: "True", zip: "94538", trade: "refrigeration" });
  });

  test("an otherwise routable service ask with danger words gets safety before lookup", () => {
    expect(localServiceRoute(["Who can repair my True freezer that smells like gas near 94538?"])).toBe("safety-first");
    expect(localServiceRoute(["My True freezer is leaking refrigerant.", "Who can fix it near 94538?"])).toBe("safety-first");
  });

  test("model instructions distinguish buying a part from installation and carry the known ZIP", () => {
    const prompt = buildSystemPrompt({ search: false, now: 0 });
    expect(prompt).toContain('"Who can install it?" is a service-company request');
    expect(prompt).toContain("Use the ZIP or city already supplied");
    expect(prompt).toContain("Do not treat past parts-supplier results as service results");
    expect(PARTS_SKILL.description).toContain("not for hiring someone to install or repair");
    expect(PARTS_SKILL.instructions).toContain("Call search_stores first");
    const tools = createFesTools({
      client: { prepare: () => {}, call: async () => { throw new Error("No lookup expected"); } },
      onPhase: async () => {},
    });
    expect(tools.find_by_brand.description).toContain("For repair or installation, use relation services");
    expect(tools.search_companies.description).toContain("Use only the equipment type as query");
  });

  test("an empty local brand-service result asks for same-place equipment fallback, not another ZIP", () => {
    const input = { brand: "True", zip: "94538", equipment: "refrigerator", relation: "services" };
    const output = { brand: { slug: "true", name: "True" }, results: [], hasMore: false, notes: [] };
    const result = { tool: "find_by_brand", input, output } as const;
    const answer = summarizeForModel(result);
    expect(answer).toContain("No companies matched");
    expect(answer).toContain("Relation searched: services");
    expect(answer).toContain("Use search_companies with type service-companies");
    expect(answer).toContain("same ZIP or city");
    expect(answer).not.toContain("Error:");
    expect(summarizeForModel({ ...result, input: { ...input, relation: "parts" } })).not.toContain("equipment type");
  });

  test.each(["brand match", "equipment match", "no matches"] as const)("a stale parts call uses the service relation: %s", async (outcome) => {
    const hasMatch = outcome === "brand match";
    const brand = { slug: "true", name: "True" };
    const company = { slug: "fixture-cooling", name: "Fixture Cooling", types: ["service-companies"], miles: 4 };
    const calls: unknown[] = [];
    const phases: FesPhaseWrite[] = [];
    const client = createFesClient({
      url: "https://directory.example.test/mcp",
      fetch: (async (_url, init) => {
        const { id, method, params } = JSON.parse(String(init?.body));
        if (id === undefined) return new Response(null, { status: 202 });
        let result: unknown = { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "fixture", version: "1" } };
        if (method === "tools/call") {
          calls.push(params);
          result = {
            structuredContent: params.name === "find_by_brand"
              ? { brand, results: hasMatch ? [company] : [] }
              : { results: outcome === "equipment match" ? [company] : [] },
          };
        }
        return Response.json({ jsonrpc: "2.0", id, result });
      }) as typeof fetch,
    });
    const tools = createFesTools({
      client,
      onPhase: async (phase) => { phases.push(phase); },
      localService: { brand: "True", zip: "94538", trade: "refrigeration" },
    });
    const answer = await tools.find_by_brand.execute!(
      { brand: "True", relation: "parts", equipment: "True T-49 door gasket", limit: 5 },
      { toolCallId: "service", messages: [], context: undefined },
    );
    const near = { zip: "94538" };
    expect(calls).toEqual([
      { name: "find_by_brand", arguments: { brand: "True", relation: "services", near, limit: 25 } },
      ...(!hasMatch ? [{ name: "search_companies", arguments: { type: "service-companies", query: "refrigeration", near, limit: 5 } }] : []),
    ]);
    expect(phases.map((phase) => "result" in phase ? phase.result.tool : "error")).toEqual(
      hasMatch ? ["find_by_brand"] : ["find_by_brand", "search_companies"],
    );
    if (!hasMatch) expect(answer).toContain("not confirmed for the brand");
    if (outcome === "equipment match") {
      expect(answer).toContain("Lead with these local service cards");
      expect(answer).not.toContain("The directory is sparse here");
    }
    if (outcome === "no matches") {
      expect(answer).toContain("manufacturer's official service contact path");
      expect(answer).not.toContain("Lead with these local service cards");
    }
  });
});
