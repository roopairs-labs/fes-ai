import type {
  FunctionReference,
  FunctionReturnType,
  OptionalRestArgs,
} from "convex/server";
import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  actionKey,
  createApprovalGate,
  PLAIN_CHAT_APPROVAL_KEY,
  type ApprovalGateDeps,
  type NoCard,
} from "../agentKit/policy";
import type { ResolvedAgent } from "../agentKit/spec";
import { isAccessDenial } from "../membership/accessGate";
import type { McpCallAuthorizer } from "./mcp";

type RunMutation = <Mutation extends FunctionReference<"mutation", "internal">>(
  mutation: Mutation,
  ...args: OptionalRestArgs<Mutation>
) => Promise<FunctionReturnType<Mutation>>;

/** What one turn knows about its chat, straight from getRequestForStream. */
export type ChatApprovalTurn = {
  threadId: Id<"threads">;
  assistantId: Id<"messages">;
  streamId?: string;
  incognito: boolean;
  agent: ResolvedAgent | null;
  /** Set only on the continuation turn of a still-valid approval. */
  approvalContinuation?: Id<"agentApprovals">;
  /** Actions the chat's earlier cards say already ran (agentApprovals.ts). */
  ranActions?: string[];
};

/**
 * The approval gate for one chat turn, wired to the approvals ledger
 * (agentApprovals.ts). The stream (inference/stream.ts) builds its gate
 * here, so tests drive the exact production wiring.
 *
 * With an agent, the gate runs in the agent's mode under its key. A plain
 * chat runs it in ask-first mode under PLAIN_CHAT_APPROVAL_KEY, so nothing
 * unaudited auto-runs there either. An approval is used only by the
 * continuation turn it started: any other turn has no approvalContinuation,
 * consumes nothing and asks for a card instead.
 */
export function createChatApprovalGate(options: {
  runMutation: RunMutation;
  userId: string;
  turn: ChatApprovalTurn;
  /** Where in the reply text the card goes. */
  contentOffset: () => number;
  /** The user lost access: end the turn (no card, no wrap-up step). */
  onAccessDenied: () => void;
  /** A card went up, so the turn can wrap up cleanly. */
  onApprovalRequested: () => void;
  onBlocked?: ApprovalGateDeps["onBlocked"];
  /** Overrides CHAT_AUTO_APPROVE_ALLOWLIST (tests). */
  allowlist?: ApprovalGateDeps["allowlist"];
}): McpCallAuthorizer {
  const { runMutation, userId, turn } = options;
  const approvalKey = turn.agent?.key ?? PLAIN_CHAT_APPROVAL_KEY;
  return createApprovalGate({
    mode: turn.agent?.permissions.mode ?? "ask_before_actions",
    incognito: turn.incognito,
    ...(options.allowlist ? { allowlist: options.allowlist } : {}),
    onAccessDenied: () => options.onAccessDenied(),
    consumeApproval: async (action) => {
      if (!turn.approvalContinuation) return null;
      return await runMutation(internal.agentApprovals.consumeApproval, {
        userId,
        threadId: turn.threadId,
        approvalId: turn.approvalContinuation,
        agentKey: approvalKey,
        serverId: action.serverId as Id<"mcpServers">,
        serverRevision: action.serverRevision,
        tool: action.tool,
        arguments: action.arguments,
        currentValues: action.currentValues,
        inputSchema: action.inputSchema,
      });
    },
    requestApproval: async (action) => {
      // requestApproval re-reads the seat in its own transaction; a refusal
      // ends the turn instead of raising a card.
      let asked: Id<"agentApprovals"> | { noCard: NoCard };
      try {
        asked = await runMutation(internal.agentApprovals.requestApproval, {
          userId,
          threadId: turn.threadId,
          assistantId: turn.assistantId,
          streamId: turn.streamId,
          agentKey: approvalKey,
          serverId: action.serverId as Id<"mcpServers">,
          serverRevision: action.serverRevision,
          contentOffset: options.contentOffset(),
          integration: action.integration,
          tool: action.tool,
          arguments: action.arguments,
          currentValues: action.currentValues,
          inputSchema: action.inputSchema,
          actions: action.actions,
          wording: action.wording,
          appSays: action.appSays,
          ...(action.toolCallId
            ? { idempotencyKey: `${turn.assistantId}:${action.toolCallId}` }
            : {}),
          approvalContinuation: turn.approvalContinuation,
          onlyReads: action.onlyReads,
          ranBefore: turn.ranActions?.includes(actionKey(action)),
        });
      } catch (error) {
        if (isAccessDenial(error)) {
          options.onAccessDenied();
          return;
        }
        // Its own refusals are plain sentences. Thrown on, one would reach
        // the model as an "Uncaught ConvexError" with a file path.
        if (error instanceof ConvexError && typeof error.data === "string") {
          return { refused: error.data };
        }
        throw error;
      }
      if (typeof asked === "object") return asked.noCard;
      options.onApprovalRequested();
    },
    recheckApproval: (approvalId) =>
      runMutation(internal.agentApprovals.approvalStillBound, {
        approvalId: approvalId as Id<"agentApprovals">,
        userId,
      }),
    recordOutcome: async (approvalId, ok, detail) => {
      await runMutation(internal.agentApprovals.recordApprovalOutcome, {
        approvalId: approvalId as Id<"agentApprovals">,
        ok,
        ...detail,
      });
    },
    ...(options.onBlocked ? { onBlocked: options.onBlocked } : {}),
  });
}
