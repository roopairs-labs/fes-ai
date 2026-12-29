import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import type { MessagePhase } from "../validators";
import type { PartialApprovalCard } from "./partialApproval";
import { projectedApprovalArguments } from "./partialApprovalOutcome";
import { actionKey } from "./policy";

export function cardOf(message: Doc<"messages"> | null, approvalId: Id<"agentApprovals">) {
  for (const phase of message?.phases ?? []) {
    if (phase.kind === "approval" && phase.approvalId === approvalId) return phase;
  }
  return null;
}

export async function patchCard(
  ctx: MutationCtx,
  row: Doc<"agentApprovals">,
  fields: {
    decision?: "approved" | "denied";
    outcome?: "executed" | "failed" | "cancelled" | "expired" | "unknown";
    answeredError?: boolean;
    reason?: string;
    expiresAt?: number;
    partialApproval?: PartialApprovalCard;
  },
) {
  const message = await ctx.db.get(row.assistantId);
  if (!message?.phases) return;
  let changed = false;
  const phases = message.phases.map((phase): MessagePhase => {
    if (phase.kind !== "approval" || phase.approvalId !== row._id) return phase;
    changed = true;
    return { ...phase, ...fields };
  });
  if (changed) {
    await ctx.db.patch(row.assistantId, { phases, updatedAt: Date.now() });
  }
}

export function ranActions(replies: Pick<Doc<"messages">, "phases">[]) {
  const now = Date.now();
  return replies.flatMap((reply) =>
    (reply.phases ?? []).flatMap((phase) => {
      if (phase.kind !== "approval") return [];
      const ran = phase.outcome
        ? phase.outcome === "executed" || phase.outcome === "unknown"
        : phase.decision === "approved" && (phase.expiresAt ?? now) < now;
      if (!ran) return [];
      const action = { ...phase, integration: phase.server };
      const projected = phase.arguments && phase.partialApproval
        ? projectedApprovalArguments(phase.arguments, phase.partialApproval)
        : undefined;
      return [actionKey(action), ...(projected && projected !== phase.arguments
        ? [actionKey({ ...action, arguments: projected })] : [])];
    }),
  );
}
