import { describe, expect, test } from "bun:test";
import type { Tool } from "ai";

import {
  AGENT_BASE_TOOLS,
  applyAgentToolPolicy,
  canonicalArguments,
  isWriteAction,
  withAgentPrompt,
  withApprovalGate,
  type ApprovalGateDeps,
  type GatedAction,
} from "../convex/agentKit/policy";
import { normalizeAgentSpec, type ResolvedAgent } from "../convex/agentKit/spec";
import { STARTER_AGENTS, findStarterAgent } from "../convex/agentKit/starters";

/* The Agents runtime rules: which tools a chat running as an agent gets,
   and the approval gate in front of integration actions. */

function fakeTool(name: string, calls: string[]): Tool {
  return {
    description: name,
    inputSchema: { type: "object" },
    execute: async () => {
      calls.push(name);
      return `${name} ran`;
    },
  } as unknown as Tool;
}

const EVERY_TOOL = [
  "calculate",
  "calculateBatch",
  "askUserQuestion",
  "getWeather",
  "createChart",
  "suggestIntegrations",
  "searchChatHistory",
  "createDocument",
  "createCodeDocument",
  "editDocument",
  "createInlineHtml",
  "generateImage",
  "fetchUrl",
  "answerQuestion",
  "search_companies",
  "nearby",
  "find_by_brand",
  "get_company",
  "check_coverage",
  "list_brands",
  "get_brand",
  "compare_companies",
  "manufacturer_locator",
  "mcp_list_tools",
  "mcp_call_tool",
  "load_skill",
];

function toolSet(calls: string[] = []) {
  return Object.fromEntries(EVERY_TOOL.map((name) => [name, fakeTool(name, calls)]));
}

function custom(overrides: Partial<ResolvedAgent> = {}): ResolvedAgent {
  return {
    key: "agent123",
    source: "user",
    version: 1,
    name: "Work Order Bot",
    instructions: "Open work orders when asked.",
    tools: { builtin: [], integrations: ["Work Orders"] },
    skills: [],
    permissions: { mode: "ask_before_actions" },
    trigger: { kind: "chat" },
    ...overrides,
  };
}

describe("tool restriction", () => {
  test("no agent leaves the tool set untouched", () => {
    const tools = toolSet();
    expect(applyAgentToolPolicy(null, tools)).toBe(tools);
  });

  test("Find Service gets the directory and locators, nothing else", () => {
    const agent = findStarterAgent("starter:find-service")!;
    const names = Object.keys(applyAgentToolPolicy(agent, toolSet())).sort();
    expect(names).toEqual(
      [
        ...AGENT_BASE_TOOLS,
        "search_companies",
        "nearby",
        "find_by_brand",
        "get_company",
        "check_coverage",
        "list_brands",
        "get_brand",
        "compare_companies",
        "manufacturer_locator",
      ].sort(),
    );
  });

  test("Parts Finder gets locators and web reading, but no directory or integrations", () => {
    const agent = findStarterAgent("starter:parts-finder")!;
    const names = Object.keys(applyAgentToolPolicy(agent, toolSet()));
    expect(names).toContain("manufacturer_locator");
    expect(names).toContain("fetchUrl");
    expect(names).toContain("answerQuestion");
    expect(names).not.toContain("search_companies");
    expect(names).not.toContain("mcp_call_tool");
    expect(names).not.toContain("generateImage");
  });

  test("integration and skill gateways only appear when granted", () => {
    const withIntegrations = Object.keys(applyAgentToolPolicy(custom(), toolSet()));
    expect(withIntegrations).toContain("mcp_list_tools");
    expect(withIntegrations).toContain("mcp_call_tool");
    expect(withIntegrations).not.toContain("load_skill");

    const withSkills = Object.keys(
      applyAgentToolPolicy(
        custom({ tools: { builtin: ["documents"], integrations: [] }, skills: ["Menu Costing"] }),
        toolSet(),
      ),
    );
    expect(withSkills).toContain("load_skill");
    expect(withSkills).toContain("createDocument");
    expect(withSkills).not.toContain("mcp_call_tool");
  });
});

describe("write detection", () => {
  test("actions that change something are writes", () => {
    for (const name of [
      "create_work_order",
      "GMAIL_SEND_EMAIL",
      "updateTicket",
      "delete-file",
      "assign_technician",
      "frobnicate",
    ]) {
      expect(isWriteAction(name)).toBe(true);
    }
  });

  test("lookups are reads", () => {
    for (const name of [
      "list_work_orders",
      "GMAIL_FETCH_EMAILS",
      "getTicket",
      "search-files",
      "get_work_order",
    ]) {
      expect(isWriteAction(name)).toBe(false);
    }
  });

  test("arguments compare in a stable form", () => {
    expect(canonicalArguments('{"b":1,"a":{"d":2,"c":3}}')).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalArguments("")).toBe("{}");
    expect(canonicalArguments("{nope")).toBeNull();
  });
});

describe("approval gate", () => {
  function gate(mode: ApprovalGateDeps["mode"], approved = false) {
    const requested: GatedAction[] = [];
    const blocked: GatedAction[] = [];
    const deps: ApprovalGateDeps = {
      mode,
      consumeApproval: async () => approved,
      requestApproval: async (action) => {
        requested.push(action);
      },
      onBlocked: async (action) => {
        blocked.push(action);
      },
    };
    return { deps, requested, blocked };
  }

  async function call(tool: Tool, input: Record<string, unknown>) {
    return await tool.execute!(input as never, {} as never);
  }

  const write = {
    integration: "Work Orders",
    tool: "create_work_order",
    arguments: '{"summary":"Fryer down","site":"Main"}',
  };

  test("a write without approval does not run and raises a card", async () => {
    const calls: string[] = [];
    const { deps, requested } = gate("ask_before_actions");
    const tools = applyAgentToolPolicy(custom(), toolSet(calls), deps);
    const result = await call(tools.mcp_call_tool, write);
    expect(calls).toEqual([]);
    expect(String(result)).toMatch(/needs the user's approval/);
    expect(requested).toEqual([
      {
        integration: "Work Orders",
        tool: "create_work_order",
        arguments: '{"site":"Main","summary":"Fryer down"}',
      },
    ]);
  });

  test("an approved write runs", async () => {
    const calls: string[] = [];
    const { deps, requested } = gate("ask_before_actions", true);
    const tools = applyAgentToolPolicy(custom(), toolSet(calls), deps);
    expect(await call(tools.mcp_call_tool, write)).toBe("mcp_call_tool ran");
    expect(calls).toEqual(["mcp_call_tool"]);
    expect(requested).toEqual([]);
  });

  test("a read-only agent refuses writes even if something claims approval", async () => {
    const calls: string[] = [];
    const { deps, requested, blocked } = gate("read_only", true);
    const tools = applyAgentToolPolicy(
      custom({ permissions: { mode: "read_only" } }),
      toolSet(calls),
      deps,
    );
    const result = await call(tools.mcp_call_tool, write);
    expect(String(result)).toMatch(/read-only/);
    expect(calls).toEqual([]);
    expect(requested).toEqual([]);
    expect(blocked).toHaveLength(1);
  });

  test("reads pass straight through", async () => {
    const calls: string[] = [];
    const { deps, requested } = gate("read_only");
    const tools = applyAgentToolPolicy(custom(), toolSet(calls), deps);
    await call(tools.mcp_call_tool, {
      integration: "Work Orders",
      tool: "list_work_orders",
    });
    expect(calls).toEqual(["mcp_call_tool"]);
    expect(requested).toEqual([]);
  });

  test("the gate wraps any tool with an execute", async () => {
    const calls: string[] = [];
    const { deps } = gate("ask_before_actions");
    const wrapped = withApprovalGate(fakeTool("mcp_call_tool", calls), deps);
    await call(wrapped, write);
    expect(calls).toEqual([]);
  });
});

describe("recipes", () => {
  test("starters are complete, read-only and honest", () => {
    expect(STARTER_AGENTS).toHaveLength(4);
    for (const agent of STARTER_AGENTS) {
      expect(agent.instructions.length).toBeGreaterThan(100);
      expect(agent.permissions.mode).toBe("read_only");
      expect(agent.trigger.kind).toBe("chat");
      const text = `${agent.name} ${agent.description} ${agent.instructions}`;
      expect(text).not.toContain("\u2014");
      expect(text).not.toMatch(/https?:\/\//);
      expect(text.toLowerCase()).not.toMatch(/\bshops?\b/);
    }
    expect(findStarterAgent("starter:parts-finder")?.instructions).toMatch(
      /Never mention or link other parts sellers/,
    );
    expect(findStarterAgent("starter:warranty-check")?.instructions).toMatch(
      /Never invent or guess warranty terms/,
    );
  });

  test("normalize trims, dedupes and rejects unsupported settings", () => {
    const spec = normalizeAgentSpec({
      name: "  Night Shift  ",
      instructions: " Watch the ovens. ",
      tools: { builtin: ["web_search", "web_search"], integrations: ["Gmail", "gmail", " "] },
      skills: [],
      permissions: { mode: "read_only" },
      trigger: { kind: "chat" },
    });
    expect(spec.name).toBe("Night Shift");
    expect(spec.tools).toEqual({ builtin: ["web_search"], integrations: ["Gmail"] });
    expect(() =>
      normalizeAgentSpec({
        ...spec,
        tools: { builtin: ["shell"] as never, integrations: [] },
      }),
    ).toThrow(/Unknown tool/);
    expect(() => normalizeAgentSpec({ ...spec, trigger: { kind: "text_message" } })).toThrow(
      /coming soon/,
    );
  });

  test("the agent's instructions ride the system prompt", () => {
    const agent = findStarterAgent("starter:warranty-check")!;
    const prompt = withAgentPrompt("BASE", agent);
    expect(prompt.startsWith("BASE\n\n<active_agent>")).toBe(true);
    expect(prompt).toContain(agent.instructions);
    expect(prompt).toContain("read-only");
    expect(withAgentPrompt("BASE", null)).toBe("BASE");
  });
});
