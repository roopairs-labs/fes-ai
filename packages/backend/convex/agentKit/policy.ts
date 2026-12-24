import type { Tool } from "ai";

import { ACCESS_ENDED_TOOL_RESULT } from "../inference/accessGuard";
import { isFesToolName } from "../fes/schemas";
import { LOCATOR_TOOL_NAME } from "../fes/locatorTypes";
import type { McpCallAuthorizer, McpDelivery } from "../inference/mcp";
import type { BuiltinToolGrant, ResolvedAgent } from "./spec";

/* What an agent may do at runtime. Two rules live here, both enforced on the
   server where the model cannot talk its way around them:

   1. Tool restriction. A chat running as an agent only gets the tools its
      recipe grants, plus a few harmless basics (calculators and the
      clarifying-question form).
   2. The approval gate. Integration actions that change something (create a
      work order, send an email) never run on the model's say-so. Default
      deny: a call skips the approval card only when the server's trusted
      provider preset plus the exact tool name are on an audited code-level
      list (CHAT_AUTO_APPROVE_ALLOWLIST). A server's own readOnlyHint is
      never trusted: any server can claim it. A read-only agent refuses
      everything else outright; an agent that may act raises an approval
      card, and the call only runs after the user approves that exact call
      on that exact server. */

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
    // Writing documents changes the chat; a read-only agent only reads the
    // documents already there (they ride the prompt, no tool needed).
    if (grant === "documents" && agent.permissions.mode === "read_only") {
      continue;
    }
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

// --- Read vs write ---------------------------------------------------------

/**
 * Tools a chat may run with no approval card, keyed on the trusted provider's
 * preset id (the Composio toolkit slug, lowercase) and the exact tool name.
 *
 * A server's own `readOnlyHint` is never trusted here: any server, a custom
 * one included, can mark a tool that deletes records as read-only. A tool's
 * name never counts either. Custom servers have no preset, so they can never
 * match, and every call to them needs an approval (or is refused for a
 * read-only agent).
 *
 * Empty by default. The FES Directory is not on it because it is not an MCP
 * gateway server: its read-only tools are built in (fes/client.ts, granted by
 * `fes_directory`) and never pass through this gate. To add a tool: confirm
 * in the provider's own docs and by reading its implementation that the exact
 * tool cannot create, change, send or delete anything for any argument; add
 * `preset: ["exact_tool_name"]` here with a comment naming that evidence; add
 * a test in tests/agentGate.test.ts; get a reviewer to sign off. A tool safe
 * enough for BINDING_READ_ALLOWLIST (unattended) is safe here too; list it in
 * both. Never list a dispatcher such as Composio's COMPOSIO_MULTI_EXECUTE_TOOL:
 * it runs whatever toolkit action its arguments name, writes included.
 */
export const CHAT_AUTO_APPROVE_ALLOWLIST: Readonly<
  Record<string, readonly string[]>
> = {};

function onAuditedList(
  allowlist: Readonly<Record<string, readonly string[]>>,
  preset: string | undefined,
  tool: string,
): boolean {
  const key = preset?.trim().toLowerCase();
  if (!key || !Object.hasOwn(allowlist, key)) return false;
  return allowlist[key].includes(tool);
}

/**
 * Whether a chat may run `tool` on a server with this preset without asking.
 * Default deny: only the audited list counts, never the server's readOnlyHint
 * and never the tool's name, so "get_and_delete_records" needs an approval
 * even when its server swears it only reads.
 */
export function isAuditedChatRead(
  preset: string | undefined,
  tool: string,
  allowlist: Readonly<Record<string, readonly string[]>> = CHAT_AUTO_APPROVE_ALLOWLIST,
): boolean {
  return onAuditedList(allowlist, preset, tool);
}

/**
 * Tools a data binding (a live chart or a React artifact's useWhirlData) may
 * run unattended, keyed on the trusted provider's preset id (the Composio
 * toolkit slug, lowercase) and the exact tool name.
 *
 * A binding replays a call hours later with nobody watching, so a server's
 * own `readOnlyHint` is never trusted here (any custom server can claim it),
 * and a tool's name never counts. Custom servers have no preset, so they can
 * never match.
 *
 * Empty by default, so every binding read is refused (decided: fail closed,
 * old bindings included). To add a tool: confirm in the provider's own docs
 * and by reading its implementation that the exact tool cannot create,
 * change, send or delete anything for any argument; add
 * `preset: ["exact_tool_name"]` here with a comment naming that evidence;
 * add a test in tests/bindingPolicy.test.ts; get a reviewer to sign off.
 */
export const BINDING_READ_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {};

/** Whether a binding may run `tool` on a server with this preset. */
export function isAuditedBindingRead(
  preset: string | undefined,
  tool: string,
  allowlist: Readonly<Record<string, readonly string[]>> = BINDING_READ_ALLOWLIST,
): boolean {
  return onAuditedList(allowlist, preset, tool);
}

// --- The approval gate ------------------------------------------------------

/** The longest canonical arguments an approval can cover. Longer calls are
 *  refused rather than truncated, so what the user approves is what runs. */
export const MAX_GATED_ARGUMENTS_CHARS = 8_000;

/** One concrete integration call, bound to the resolved server row and its
 *  config revision, with arguments in a stable form so "the call the user
 *  approved" and "the call being made" compare exactly. */
export type GatedAction = {
  /** The server's display name, for the card and messages only. */
  integration: string;
  serverId: string;
  serverRevision: string;
  tool: string;
  /** Canonical JSON (sorted keys) of the call's arguments. */
  arguments: string;
  toolCallId?: string;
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

export type ApprovalGateDeps = {
  mode: ResolvedAgent["permissions"]["mode"];
  /** Incognito chats keep no approval rows, so writes are refused there. */
  incognito?: boolean;
  /** Overrides CHAT_AUTO_APPROVE_ALLOWLIST (tests). */
  allowlist?: Readonly<Record<string, readonly string[]>>;
  /** Use up a matching approval the user granted. Its id when one existed;
   *  `{ accessDenied: true }` when the user lost access, which is not a
   *  missing approval and must never raise a new card. */
  consumeApproval: (action: GatedAction) => Promise<ConsumedApproval>;
  /** The user lost access: end the turn (no card, no wrap-up step). */
  onAccessDenied?: () => void | Promise<void>;
  /** Put an approval card in the chat for this call (it takes the place of
   *  the call's pending tool chip). */
  requestApproval: (action: GatedAction) => Promise<void>;
  /** Record on the approval whether the approved call worked, or, when
   *  access ended, whether it was never sent or its outcome is unknown. */
  recordOutcome?: (
    approvalId: string,
    ok: boolean,
    detail?: { delivery: McpDelivery },
  ) => Promise<void>;
  /** Settle the pending tool chip for a call the gate refused. */
  onBlocked?: (
    action: { integration: string; tool: string },
    reason: string,
  ) => Promise<void>;
};

export type ConsumedApproval = string | null | { accessDenied: true };

export function readOnlyRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: this agent is read-only, and "${action.tool}" on ${action.integration} is not on FES AI's audited list of read-only tools, so it was not run and nothing was changed. Tell the user what you would have done and that they can do it themselves or switch to an agent that may take actions (it asks for approval first).`;
}

export function approvalPendingMessage(action: GatedAction): string {
  return `Not run yet: "${action.tool}" on ${action.integration} may change something (it is not on FES AI's audited list of read-only tools), so it needs the user's approval first. An approval card is on their screen now. End your turn with one short sentence pointing at the card. Do not claim the action happened. If they approve, call ${MCP_CALL_TOOL} again with exactly the same integration, tool and arguments.`;
}

export function argumentsTooLongRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: the arguments for "${action.tool}" on ${action.integration} are longer than ${MAX_GATED_ARGUMENTS_CHARS.toLocaleString("en-US")} characters, too long to show the user for approval, so it was not run and nothing was changed. Split the work into smaller calls.`;
}

export function incognitoRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: "${action.tool}" on ${action.integration} may change something, and actions that need approval are off in incognito chats. Nothing was changed. Tell the user to run this agent in a regular chat to take actions.`;
}

const UNVERIFIED_SERVER_REFUSAL =
  "Blocked: this integration could not be verified for approval, so the action was not run and nothing was changed.";

/**
 * The gate the MCP gateway runs before sending a call (inference/mcp.ts). It
 * only sees calls whose tool is in the resolved server's own listing. Audited
 * reads (isAuditedChatRead) pass; everything else, including tools the server
 * marks readOnlyHint, is refused for a read-only agent and needs a matching
 * approval for an agent that may act. Refusing (not asking) is the read-only
 * rule because an approved call to a server that lied about its hint would
 * still change something, which a read-only agent promises never to do.
 */
export function createApprovalGate(deps: ApprovalGateDeps): McpCallAuthorizer {
  return async ({ server, tool, rawArguments, toolCallId }) => {
    if (isAuditedChatRead(server.preset, tool.name, deps.allowlist)) {
      return { allow: true };
    }
    const named = { integration: server.name, tool: tool.name };
    const block = async (reason: string, message: string) => {
      await deps.onBlocked?.(named, reason);
      return { allow: false as const, message };
    };
    if (deps.mode !== "ask_before_actions") {
      return block("Blocked: this agent is read-only", readOnlyRefusal(named));
    }
    const args = canonicalArguments(rawArguments);
    if (!server.id || !server.revision || args === null) {
      return block("Blocked: integration not verified", UNVERIFIED_SERVER_REFUSAL);
    }
    if (args.length > MAX_GATED_ARGUMENTS_CHARS) {
      return block("Blocked: arguments too long to approve", argumentsTooLongRefusal(named));
    }
    if (deps.incognito) {
      return block("Blocked: no actions in incognito chats", incognitoRefusal(named));
    }
    const action: GatedAction = {
      ...named,
      serverId: server.id,
      serverRevision: server.revision,
      arguments: args,
      ...(toolCallId ? { toolCallId } : {}),
    };
    const approvalId = await deps.consumeApproval(action);
    if (approvalId !== null && typeof approvalId === "object") {
      await deps.onAccessDenied?.();
      return { allow: false, message: ACCESS_ENDED_TOOL_RESULT };
    }
    if (approvalId) {
      return {
        allow: true,
        settle: async ({ ok, delivery }) => {
          await deps.recordOutcome?.(approvalId, ok, ...(delivery ? [{ delivery }] : []));
        },
      };
    }
    await deps.requestApproval(action);
    return { allow: false, message: approvalPendingMessage(action) };
  };
}

/**
 * The tool set a chat turn actually gets. Without an agent nothing changes.
 * With one, tools outside its grants are dropped. Integration calls are gated
 * inside the MCP gateway (createApprovalGate), where the resolved server and
 * its own tool listing are known.
 */
export function applyAgentToolPolicy<T extends Record<string, Tool>>(
  agent: ResolvedAgent | null,
  tools: T,
): Record<string, Tool> {
  if (!agent) return tools;
  const out: Record<string, Tool> = {};
  for (const [name, value] of Object.entries(tools)) {
    if (!isToolAllowedForAgent(agent, name)) continue;
    out[name] = value;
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
      ? "This agent is read-only: never create, send, update or delete anything through an integration, and never create or edit documents. You can read documents already in this chat."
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
