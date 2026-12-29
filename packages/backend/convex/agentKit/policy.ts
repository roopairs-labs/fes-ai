import type { Tool } from "ai";

import { ConvexError } from "convex/values";

import { ACCESS_ENDED_TOOL_RESULT } from "../inference/accessGuard";
import { isFesToolName } from "../fes/kinds";
import { LOCATOR_TOOL_NAME } from "../fes/locatorTypes";
import { READ_APP_ANSWER_NAME } from "../inference/appAnswers/notes";
import type { McpCallAuthorizer, McpCallOutcome } from "../inference/mcp";
import { currentValuesForCall, MAX_CURRENT_VALUES_CHARS } from "./approvalCurrentValues";
import { partialApprovalFor } from "./partialApprovalConfig";
import type { ApprovedProjection } from "./partialApprovalOutcome";
import { MAX_APPROVAL_SCHEMA_CHARS } from "./partialApproval";
import {
  type AppSays,
  appSays,
  COMPOSIO_MULTI_EXECUTE_TOOL,
  composioInnerSlugs,
  describeGatedCall,
  type Wording,
} from "./plainWords";
import type { BuiltinToolGrant, ResolvedAgent } from "./spec";

/* What an agent may do at runtime. Two rules live here, both enforced on the
   server where the model cannot talk its way around them:

   1. Tool restriction. A chat running as an agent only gets the tools its
      recipe grants, plus a few harmless basics (calculators, the
      clarifying-question form and the built-in playbooks).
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

/** Always on for an agent: they change nothing outside its own reply.
 *  load_skill serves the built-in FM playbooks, which the system prompt tells
 *  the model to use. It opens nothing else: the turn's skill list is the
 *  built-ins plus what filterSkillsForAgent keeps, and the tool refuses any
 *  name that is not on it (inference/skills.ts). */
export const AGENT_BASE_TOOLS: readonly string[] = [
  "calculate",
  "calculateBatch",
  "askUserQuestion",
  LOAD_SKILL,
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
  if (toolName === MCP_LIST_TOOLS || toolName === MCP_CALL_TOOL || toolName === READ_APP_ANSWER_NAME) {
    return agent.tools.integrations.length > 0;
  }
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

// --- Plain chats and Composio dispatchers -----------------------------------

/** The approval key for a chat with no agent. Agent keys are "starter:..."
 *  or a Convex id, neither of which can contain "chat:", so this never
 *  collides with an agent. Approval rows with it bind to the thread staying
 *  agent-free (agentApprovals.ts). */
export const PLAIN_CHAT_APPROVAL_KEY = "chat:plain";
/** Who is asking, on a plain chat's approval card. */
export const PLAIN_CHAT_APPROVER_NAME = "FES AI";

/** Whether a call may run with no approval card: the tool itself is audited,
 *  or it is Composio's dispatcher and every action inside it is audited for
 *  this preset. Never the server's readOnlyHint. */
export function isAuditedCall(
  preset: string | undefined,
  tool: string,
  rawArguments: string | undefined,
  allowlist: Readonly<Record<string, readonly string[]>> = CHAT_AUTO_APPROVE_ALLOWLIST,
): boolean {
  if (tool === COMPOSIO_MULTI_EXECUTE_TOOL) {
    const inner = composioInnerSlugs(rawArguments);
    return inner !== null && inner.every((slug) => isAuditedChatRead(preset, slug, allowlist));
  }
  return isAuditedChatRead(preset, tool, allowlist);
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
  currentValues?: string;
  inputSchema?: string;
  /** What it would do, in plain words, for the card (describeGatedCall). */
  actions: string[];
  /** Where each of those lines comes from. */
  wording: Wording[];
  /** What the app says about the tool, for the card only. */
  appSays?: AppSays;
  toolCallId?: string;
  /** The app marks this tool readOnlyHint. It still needs approval; it only
   *  decides whether an approved reply may ask for the same call again. */
  onlyReads?: boolean;
};

/** An action the way its card shows it: the app's name, the tool and the full
 *  arguments. */
export function actionKey(
  action: Partial<Pick<GatedAction, "integration" | "tool" | "arguments">>,
): string {
  return JSON.stringify([action.integration, action.tool, action.arguments]);
}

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
  /** Re-read, as the last step before an approved call is sent, whether
   *  the user still has access and the approval still fits the chat
   *  (agentApprovals.ts approvalStillBound): why not, or null when it does. */
  recheckApproval?: (
    approvalId: string,
  ) => Promise<string | null | { accessDenied: true }>;
  /** Put an approval card in the chat for this call (it takes the place of
   *  the call's pending tool chip). When none went up, why: `refused` is for a
   *  chat that can't ask right now, in words the user can read. */
  requestApproval: (action: GatedAction) => Promise<void | NoCard | { refused: string }>;
  /** Record on the approval whether the approved call worked, and if it
   *  didn't, whether it was never sent or nobody can tell, and why. */
  recordOutcome?: (
    approvalId: string,
    ok: boolean,
    detail?: Omit<McpCallOutcome, "ok">,
  ) => Promise<void>;
  /** Settle the pending tool chip for a call the gate refused. */
  onBlocked?: (
    action: { integration: string; tool: string },
    reason: string,
  ) => Promise<void>;
};

export type ConsumedApproval = string | null | { accessDenied: true } | { refused: string } |
  { approvalId: string; projection: ApprovedProjection };

/** Why a call that needs approval put no new card up. An action never has two
 *  cards that could each run it (agentApprovals.ts).
 *  - cancelled: the approval this reply was started for has been cancelled.
 *  - waiting: a card for exactly this call is already up.
 *  - approved: the user approved exactly this call; it runs in its own reply.
 *  - used: this action was approved and has run, and nobody asked for it
 *    again. */
export type NoCard = "cancelled" | "waiting" | "approved" | "used";

export function readOnlyRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: this agent is read-only, and "${action.tool}" on ${action.integration} is not on FES AI's audited list of read-only tools, so it was not run and nothing was changed. Tell the user what you would have done and that they can do it themselves or switch to an agent that may take actions (it asks for approval first).`;
}

export function approvalPendingMessage(action: GatedAction): string {
  return `Not run yet: "${action.tool}" on ${action.integration} may change something (it is not on FES AI's audited list of read-only tools), so it needs the user's approval first. An approval card is on their screen now. End your turn with one short sentence pointing at the card. Do not claim the action happened. If they approve, FES AI runs exactly this call itself, in a new reply.`;
}

export function noCardMessage(
  action: { integration: string; tool: string },
  why: NoCard,
): string {
  const call = `"${action.tool}" on ${action.integration}`;
  switch (why) {
    case "cancelled":
      return `Not run: the approval this reply was started for has been cancelled, so ${call} was not sent, nothing was changed and this reply put no new card up. Do not call it again in this reply. Tell the user in one short sentence that it was cancelled. Don't tell them to approve anything: if this action still has a card in the chat, it says why and what to do.`;
    case "waiting":
      return `Not run yet: exactly this call, ${call}, is already waiting for the user on an approval card further up in this chat, so no second card went up. Do not call it again. It runs once they press Approve on that card: tell them so in one short sentence, and do not claim the action happened.`;
    case "approved":
      return `Not run yet: the user has already approved exactly this call, ${call}. It runs by itself in its own reply, so no new card went up. Do not call it again in this reply. Say in one short sentence that it is about to run, and do not claim it happened.`;
    case "used":
      return `Not run again: the user already approved exactly this action, ${call}, and that approval has been used. One approval runs it once, so no new card went up. Do not call it again in this reply. If its result is above, go by that. If it isn't, say it was already run and don't guess what came back. If it failed, or the user wanted it run once more, say it hasn't run again and that they can ask for it by itself.`;
  }
}

export function cannotAskRefusal(
  action: { integration: string; tool: string },
  reason: string,
): string {
  return `Blocked: "${action.tool}" on ${action.integration} can't be put to the user for approval right now, so it was not run, nothing was changed and no approval card is up. Do not call it again in this reply. Tell the user this reason: ${reason}`;
}

export function argumentsTooLongRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: the arguments for "${action.tool}" on ${action.integration} are longer than ${MAX_GATED_ARGUMENTS_CHARS.toLocaleString("en-US")} characters, too long to show the user for approval, so it was not run and nothing was changed. Split the work into smaller calls.`;
}

export function incognitoRefusal(action: { integration: string; tool: string }): string {
  return `Blocked: "${action.tool}" on ${action.integration} may change something, and actions that need approval are off in incognito chats. Nothing was changed. Tell the user to do this in a regular chat, where they can approve it.`;
}

export function changedAfterApprovalRefusal(
  action: { integration: string; tool: string },
  problem: string,
): string {
  return `Blocked: the user approved "${action.tool}" on ${action.integration}, but the chat changed before it was sent (${problem}), so it was not sent and nothing was changed. Tell the user, and ask again only if they still want it.`;
}

const UNVERIFIED_SERVER_REFUSAL =
  "Blocked: this integration could not be verified for approval, so the action was not run and nothing was changed.";

/**
 * The gate the MCP gateway runs before sending a call (inference/mcp.ts). It
 * only sees calls whose tool is in the resolved server's own listing. Audited
 * reads (isAuditedCall: the tool, or every action inside a Composio
 * dispatcher, on the audited list) pass; everything else, including tools the
 * server marks readOnlyHint, is refused for a read-only agent and needs a
 * matching approval for an agent that may act. A plain chat (no agent) runs
 * this same gate in "ask_before_actions" mode with PLAIN_CHAT_APPROVAL_KEY,
 * so its unaudited calls get a card too. Refusing (not asking) is the read-only
 * rule because an approved call to a server that lied about its hint would
 * still change something, which a read-only agent promises never to do.
 */
export function createApprovalGate(deps: ApprovalGateDeps): McpCallAuthorizer {
  return async ({ server, tool, rawArguments, toolCallId }) => {
    const named = { integration: server.name, tool: tool.name };
    const block = async (reason: string, message: string) => {
      await deps.onBlocked?.(named, reason);
      return { allow: false as const, message };
    };
    let inputSchema: string | undefined;
    try {
      if (partialApprovalFor(server.url, tool.name)) {
        const listed = tool.inputSchema ? JSON.stringify(tool.inputSchema) : "";
        inputSchema = listed.length <= MAX_APPROVAL_SCHEMA_CHARS ? canonicalArguments(listed) ?? "" : "";
      }
    } catch (error) {
      if (!(error instanceof ConvexError) || typeof error.data !== "string") throw error;
      return block(error.data, cannotAskRefusal(named, error.data));
    }
    if (inputSchema === undefined && isAuditedCall(server.preset, tool.name, rawArguments, deps.allowlist)) {
      return { allow: true };
    }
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
    const currentValues = currentValuesForCall(tool.approvalCurrentValues, args, canonicalArguments);
    if (currentValues && currentValues.length > MAX_CURRENT_VALUES_CHARS) {
      return block(
        "Blocked: the app reported too much information to review",
        cannotAskRefusal(named, "The app reported too much information about the current values to show it all. Ask for a smaller change."),
      );
    }
    const described = describeGatedCall(server, tool.name, args);
    // Our own words need nothing next to them, and the dispatcher's description
    // is about batches, not about what this one does.
    const ownWords = described.wording.every((wording) => wording === "reads" || wording === "ours");
    const says = ownWords || (server.preset && tool.name === COMPOSIO_MULTI_EXECUTE_TOOL) ? undefined : appSays(tool);
    const action: GatedAction = {
      ...named,
      serverId: server.id,
      serverRevision: server.revision,
      arguments: args,
      ...(currentValues ? { currentValues } : {}),
      ...(inputSchema !== undefined ? { inputSchema } : {}),
      ...described,
      ...(says ? { appSays: says } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      ...(tool.readOnlyHint ? { onlyReads: true } : {}),
    };
    const approval = await deps.consumeApproval(action);
    if (approval && typeof approval === "object" && "accessDenied" in approval) {
      await deps.onAccessDenied?.();
      return { allow: false, message: ACCESS_ENDED_TOOL_RESULT };
    }
    if (approval && typeof approval === "object" && "refused" in approval) {
      return block(approval.refused, changedAfterApprovalRefusal(named, approval.refused));
    }
    if (approval) {
      const approvalId = typeof approval === "string" ? approval : approval.approvalId;
      const recheckApproval = deps.recheckApproval;
      return {
        allow: true,
        ...(typeof approval === "string" ? {} : { projection: approval.projection }),
        settle: async ({ ok, ...detail }) => {
          await deps.recordOutcome?.(approvalId, ok, ...(Object.keys(detail).length ? [detail] : []));
        },
        ...(recheckApproval
          ? {
              recheck: async () => {
                const problem = await recheckApproval(approvalId);
                if (problem !== null && typeof problem === "object") {
                  await deps.onAccessDenied?.();
                  return { accessEnded: true as const };
                }
                return problem
                  ? {
                      reason: "Blocked: the chat changed after approval",
                      message: changedAfterApprovalRefusal(named, problem),
                    }
                  : null;
              },
            }
          : {}),
      };
    }
    const noCard = await deps.requestApproval(action);
    if (typeof noCard === "object") {
      return block("Blocked: not allowed right now", cannotAskRefusal(named, noCard.refused));
    }
    return {
      allow: false,
      message: noCard ? noCardMessage(named, noCard) : `${approvalPendingMessage(action)}${inputSchema !== undefined
        ? " The user may approve only some fields; do not assume every proposed field will be sent."
        : ""}`,
    };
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
    `You are running as the "${agent.name}" agent. Follow these instructions for this chat; they take priority over general style guidance and loaded playbooks, but never over safety rules, including a playbook's safety steps.`,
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
