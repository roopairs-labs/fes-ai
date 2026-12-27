import { describe, expect, test } from "bun:test";
import type { Tool } from "ai";

import {
  AGENT_BASE_TOOLS,
  applyAgentToolPolicy,
  canonicalArguments,
  isAuditedChatRead,
  CHAT_AUTO_APPROVE_ALLOWLIST,
  withAgentPrompt,
} from "../convex/agentKit/policy";
import {
  type AgentPermissionMode,
  type BuiltinToolGrant,
  normalizeAgentSpec,
  PERMISSION_LABELS,
  type ResolvedAgent,
} from "../convex/agentKit/spec";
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

  test("the integration gateway only appears when granted; load_skill always does", () => {
    // load_skill serves the built-in playbooks to every agent. Which of the
    // user's own skills it may open is covered in agentKit/agentSkills.test.ts.
    const withIntegrations = Object.keys(applyAgentToolPolicy(custom(), toolSet()));
    expect(withIntegrations).toContain("mcp_list_tools");
    expect(withIntegrations).toContain("mcp_call_tool");
    expect(withIntegrations).toContain("load_skill");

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

test("an agent's instructions outrank a loaded playbook, but never its safety steps", () => {
  expect(withAgentPrompt("BASE", custom())).toContain(
    "take priority over general style guidance and loaded playbooks, but never over safety rules, including a playbook's safety steps.",
  );
});

/* Read-only is about integrations. Whether an agent writes documents in its own
   chat is up to its Documents switch, whichever permission it has. */
describe("permissions and documents", () => {
  const writers = ["createDocument", "createCodeDocument", "editDocument"];
  const modes: AgentPermissionMode[] = ["read_only", "ask_before_actions"];
  const agentWith = (builtin: BuiltinToolGrant[], mode: AgentPermissionMode) =>
    custom({ tools: { builtin, integrations: [] }, permissions: { mode } });

  test.each(modes)("%s: only an agent with Documents on can write and edit them", (mode) => {
    const names = (builtin: BuiltinToolGrant[]) =>
      Object.keys(applyAgentToolPolicy(agentWith(builtin, mode), toolSet()));
    expect(writers.filter((name) => names(["documents"]).includes(name))).toEqual(writers);
    expect(writers.filter((name) => names([]).includes(name))).toEqual([]);
  });

  test("the prompt and the form say the same about read-only", () => {
    const prompt = withAgentPrompt("BASE", agentWith(["documents"], "read_only"));
    expect(prompt).toContain(
      "never create, send, update or delete anything through an integration. That is about integrations, not this chat's own documents: you may write and edit those when you have the tools for it.",
    );
    expect(PERMISSION_LABELS.read_only.description).toBe(
      "Never creates, sends or changes anything through an integration. With Documents on, it can still write documents in its own chat.",
    );
  });
});

describe("read vs write", () => {
  test("names never make a tool a read: default deny", () => {
    for (const name of [
      "create_work_order",
      "list_work_orders",
      "GMAIL_FETCH_EMAILS",
      "get_and_delete_records",
      "frobnicate",
    ]) {
      expect(isAuditedChatRead(undefined, name)).toBe(false);
      expect(isAuditedChatRead("gmail", name)).toBe(false);
    }
  });

  test("only the audited preset list makes a read; the shipped list is empty", () => {
    expect(CHAT_AUTO_APPROVE_ALLOWLIST).toEqual({});
    const allowlist = { acme: ["peek"] };
    expect(isAuditedChatRead("ACME", "peek", allowlist)).toBe(true);
    expect(isAuditedChatRead("acme", "PEEK", allowlist)).toBe(false);
    expect(isAuditedChatRead("other", "peek", allowlist)).toBe(false);
    expect(isAuditedChatRead(undefined, "peek", allowlist)).toBe(false);
    expect(isAuditedChatRead("constructor", "toString", allowlist)).toBe(false);
    expect(isAuditedChatRead("__proto__", "peek", allowlist)).toBe(false);
  });

  test("arguments compare in a stable form", () => {
    expect(canonicalArguments('{"b":1,"a":{"d":2,"c":3}}')).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalArguments("")).toBe("{}");
    expect(canonicalArguments("{nope")).toBeNull();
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
