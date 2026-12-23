import type { Tool } from "ai";

import { isFesToolName } from "../fes/schemas";
import { LOCATOR_TOOL_NAME } from "../fes/locatorTypes";
import type { BuiltinToolGrant, ResolvedAgent } from "./spec";

/* What an agent may do at runtime. Two rules live here, both enforced on the
   server where the model cannot talk its way around them:

   1. Tool restriction. A chat running as an agent only gets the tools its
      recipe grants, plus a few harmless basics (calculators and the
      clarifying-question form).
   2. The approval gate. Integration actions that change something (create a
      work order, send an email) never run on the model's say-so. A read-only
      agent refuses them outright; an agent that may act raises an approval
      card, and the call only runs after the user approves that exact call. */

const MCP_LIST_TOOLS = "mcp_list_tools";
const MCP_CALL_TOOL = "mcp_call_tool";
const LOAD_SKILL = "load_skill";

/** Always on for an agent: no side effects, no data leaves the chat. */
export const AGENT_BASE_TOOLS: readonly string[] = [
  "calculate",
  "calculateBatch",
  "askUserQuestion",
];

const GRANT_TOOLS: Record<
  Exclude<BuiltinToolGrant, "fes_directory">,
  readonly string[]
> = {
  manufacturer_locator: [LOCATOR_TOOL_NAME],
  web_search: ["answerQuestion", "fetchUrl"],
  documents: ["createDocument", "createCodeDocument", "editDocument"],
};

/** Whether the agent may see a tool with this name. */
export function isToolAllowedForAgent(
  agent: ResolvedAgent,
  toolName: string,
): boolean {
  if (AGENT_BASE_TOOLS.includes(toolName)) return true;
  const builtin = agent.tools.builtin;
  if (isFesToolName(toolName)) return builtin.includes("fes_directory");
  for (const grant of builtin) {
    if (grant === "fes_directory") continue;
    if (GRANT_TOOLS[grant].includes(toolName)) return true;
  }
  if (toolName === MCP_LIST_TOOLS || toolName === MCP_CALL_TOOL) {
    return agent.tools.integrations.length > 0;
  }
  if (toolName === LOAD_SKILL) return agent.skills.length > 0;
  return false;
}

/** Keep only the integrations the agent names (case-insensitive). */
export function filterServersForAgent<T extends { name: string }>(
  servers: readonly T[],
  agent: ResolvedAgent | null,
): T[] {
  if (!agent) return [...servers];
  const allowed = new Set(
    agent.tools.integrations.map((name) => name.trim().toLowerCase()),
  );
  return servers.filter((server) =>
    allowed.has(server.name.trim().toLowerCase()),
  );
}

/** Keep only the skills the agent names (case-insensitive). */
export function filterSkillsForAgent<T extends { name: string }>(
  skills: readonly T[],
  agent: ResolvedAgent | null,
): T[] {
  if (!agent) return [...skills];
  const allowed = new Set(
    agent.skills.map((name) => name.trim().toLowerCase()),
  );
  return skills.filter((skill) => allowed.has(skill.name.trim().toLowerCase()));
}

// --- Write detection --------------------------------------------------------

const WRITE_WORDS = new Set([
  "create", "send", "update", "delete", "remove", "add", "post", "insert",
  "upsert", "patch", "put", "set", "write", "edit", "modify", "cancel",
  "close", "assign", "approve", "reject", "reply", "forward", "archive",
  "move", "schedule", "book", "submit", "pay", "charge", "refund", "invite",
  "publish", "upload", "mark", "complete", "start", "stop", "trigger", "run",
  "execute", "transfer", "merge", "comment", "dispatch", "purchase",
  "share", "rename", "copy", "draft", "label", "star", "trash", "enable",
  "disable", "revoke", "grant", "reset", "sync", "import",
]);

const READ_WORDS = new Set([
  "get", "list", "search", "find", "fetch", "read", "query", "lookup",
  "describe", "retrieve", "view", "show", "count", "check", "preview",
  "download", "export", "browse", "summarize", "inspect", "status",
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Whether an integration tool changes something. Conservative on purpose: a
 * name with any write word is a write, a name with only read words is a read,
 * and a name we cannot place is treated as a write, so an unfamiliar tool
 * asks first instead of acting.
 */
export function isWriteAction(toolName: string): boolean {
  const parts = words(toolName);
  if (parts.some((part) => WRITE_WORDS.has(part))) return true;
  if (parts.some((part) => READ_WORDS.has(part))) return false;
  return true;
}

// --- The approval gate ------------------------------------------------------

/** One concrete integration call, with its arguments in a stable form so
 *  "the call the user approved" and "the call being made" compare exactly. */
export type GatedAction = {
  integration: string;
  tool: string;
  /** Canonical JSON (sorted keys) of the call's arguments. */
  arguments: string;
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [
          key,
          canonicalize((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

/** Stable JSON for an arguments string; null when it does not parse. */
export function canonicalArguments(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return "{}";
  try {
    return JSON.stringify(canonicalize(JSON.parse(trimmed)));
  } catch {
    return null;
  }
}

export function describeGatedAction(input: unknown): GatedAction | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  if (typeof record.integration !== "string" || typeof record.tool !== "string") {
    return null;
  }
  const args = canonicalArguments(
    typeof record.arguments === "string" ? record.arguments : undefined,
  );
  if (args === null) return null;
  return {
    integration: record.integration.trim(),
    tool: record.tool.trim(),
    arguments: args,
  };
}

export type ApprovalGateDeps = {
  mode: ResolvedAgent["permissions"]["mode"];
  /** Use up a matching approval the user granted. True when one existed. */
  consumeApproval: (action: GatedAction) => Promise<boolean>;
  /** Put an approval card in the chat for this call (it takes the place of
   *  the call's pending tool chip). */
  requestApproval: (action: GatedAction) => Promise<void>;
  /** Settle the pending tool chip for a call a read-only agent refused. */
  onBlocked?: (action: GatedAction, reason: string) => Promise<void>;
};

export function readOnlyRefusal(action: GatedAction): string {
  return `Blocked: this agent is read-only, so "${action.tool}" on ${action.integration} was not run and nothing was changed. Tell the user what you would have done and that they can do it themselves or switch to an agent that may take actions.`;
}

export function approvalPendingMessage(action: GatedAction): string {
  return `Not run yet: "${action.tool}" on ${action.integration} changes something, so it needs the user's approval first. An approval card is on their screen now. End your turn with one short sentence pointing at the card. Do not claim the action happened. If they approve, call ${MCP_CALL_TOOL} again with exactly the same integration, tool and arguments.`;
}

/** Wrap mcp_call_tool so write calls pass through the approval gate. Reads
 *  and calls that fail to parse go straight to the real tool, which already
 *  rejects bad arguments without sending anything. */
export function withApprovalGate(inner: Tool, deps: ApprovalGateDeps): Tool {
  const execute = inner.execute;
  if (!execute) return inner;
  return {
    ...inner,
    execute: async (input: unknown, options: unknown) => {
      const action = describeGatedAction(input);
      if (!action || !isWriteAction(action.tool)) {
        return execute(input as never, options as never);
      }
      if (deps.mode === "read_only") {
        await deps.onBlocked?.(action, "Blocked: this agent is read-only");
        return readOnlyRefusal(action);
      }
      if (await deps.consumeApproval(action)) {
        return execute(input as never, options as never);
      }
      await deps.requestApproval(action);
      return approvalPendingMessage(action);
    },
  } as Tool;
}

/**
 * The tool set a chat turn actually gets. Without an agent nothing changes.
 * With one, tools outside its grants are dropped and, when a gate is given,
 * integration calls are wrapped by it.
 */
export function applyAgentToolPolicy<T extends Record<string, Tool>>(
  agent: ResolvedAgent | null,
  tools: T,
  gate?: ApprovalGateDeps,
): Record<string, Tool> {
  if (!agent) return tools;
  const out: Record<string, Tool> = {};
  for (const [name, value] of Object.entries(tools)) {
    if (!isToolAllowedForAgent(agent, name)) continue;
    out[name] =
      name === MCP_CALL_TOOL && gate ? withApprovalGate(value, gate) : value;
  }
  return out;
}

/** The block appended to the system prompt for a chat running as an agent. */
export function agentPromptBlock(agent: ResolvedAgent | null): string {
  if (!agent) return "";
  const lines = [
    "<active_agent>",
    `You are running as the "${agent.name}" agent. Follow these instructions for this chat; they take priority over general style guidance but never over safety rules.`,
    agent.instructions,
    "This agent only has some of the capabilities described above. Use only the tools actually available in this chat; anything else is switched off for this agent, so do not offer it.",
    agent.permissions.mode === "read_only"
      ? "This agent is read-only: never create, send, update or delete anything through an integration."
      : "This agent may take actions, but every action that changes something needs the user's approval through an approval card first. Never say an action happened until its tool result confirms it.",
    "</active_agent>",
  ];
  return lines.join("\n");
}

export function withAgentPrompt(
  systemPrompt: string,
  agent: ResolvedAgent | null,
): string {
  const block = agentPromptBlock(agent);
  return block ? `${systemPrompt}\n\n${block}` : systemPrompt;
}

/** Swapped in after an approval card goes up, so the turn ends cleanly. */
export const APPROVAL_WRAPUP_INSTRUCTION =
  "An approval card is on the user's screen now and tool use for this reply is over. End your turn with at most one short sentence pointing at the card. Do not claim the action happened, and do not repeat its details in prose.";
