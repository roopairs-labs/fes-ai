import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { MAX_APPROVED_READ_VALUES } from "../connectedApps/approvalReads";
import { closedToOwner } from "../sharing/chatCompany";
import {
  matchingApprovedRead,
  matchingApprovedWrite,
  type ApprovedReadReceipt,
} from "./approvedReadReceipt";

const READ_AGE_MS = 30 * 60 * 1000;

function privateChat(thread: Doc<"threads"> | null, userId: string): thread is Doc<"threads"> {
  return !!thread && thread.userId === userId && !thread.lock && !thread.incognito && thread.deletedAt === undefined &&
    !thread.shareId && (thread.audience === undefined || thread.audience === "private");
}

export async function approvedReadFields(
  ctx: QueryCtx,
  row: Doc<"agentApprovals">,
  receipt: ApprovedReadReceipt,
  now: number,
) {
  if (row.status !== "used" || row.partialApproval || row.decidedAt === undefined || row.usedAt === undefined ||
    row.bindingVoidedAt || !row.serverId || !row.serverRevision || receipt.values.length > MAX_APPROVED_READ_VALUES) return {};
  const [thread, server, message] = await Promise.all([
    ctx.db.get(row.threadId), ctx.db.get(row.serverId), ctx.db.get(row.assistantId),
  ]);
  if (!privateChat(thread, row.userId) || server?.userId !== row.userId || !server.enabled ||
    !message || message.threadId !== row.threadId || message.userId !== row.userId ||
    !message.phases?.some((phase) => phase.kind === "approval" && phase.approvalId === row._id)) return {};
  const read = matchingApprovedRead(server.url, row.tool, JSON.parse(row.arguments));
  if (!read || await read.key() !== receipt.key || await closedToOwner(ctx, thread, row.userId)) return {};
  return {
    readRecordKey: receipt.key,
    readRecordAt: now,
    readRecordValues: receipt.values,
    readWorkspaceId: thread.workspaceId,
  };
}

export async function approvedReadSnapshot(
  ctx: QueryCtx,
  thread: Doc<"threads">,
  server: Doc<"mcpServers">,
  call: Pick<Doc<"agentApprovals">, "tool" | "arguments" | "userId" | "serverRevision">,
  now: number,
): Promise<string | undefined> {
  if (!privateChat(thread, call.userId) || server.userId !== call.userId || !call.serverRevision) return;
  const match = matchingApprovedWrite(server.url, call.tool, JSON.parse(call.arguments));
  if (!match || await closedToOwner(ctx, thread, call.userId)) return;
  const key = await match.key();
  const receipt = await ctx.db.query("agentApprovals")
    .withIndex("by_thread_server_revision_read_key_at", (q) =>
      q.eq("threadId", thread._id).eq("serverId", server._id).eq("serverRevision", call.serverRevision)
        .eq("readRecordKey", key).gte("readRecordAt", now - READ_AGE_MS))
    .order("desc")
    .first();
  if (!receipt?.readRecordValues || receipt.readRecordAt === undefined || receipt.readRecordAt > now ||
    receipt.userId !== call.userId || receipt.status !== "used" || receipt.outcome !== "executed" ||
    receipt.readWorkspaceId !== thread.workspaceId) return;
  const message = await ctx.db.get(receipt.assistantId);
  if (!message || message.threadId !== thread._id || message.userId !== call.userId ||
    !message.phases?.some((phase) => phase.kind === "approval" && phase.approvalId === receipt._id)) return;
  const values = JSON.parse(receipt.readRecordValues) as Record<string, unknown>;
  const fields = Object.keys(match.changes).sort().flatMap((name) => (
    Object.hasOwn(values, name) ? [{ path: [...match.changesPath, name], value: values[name] }] : []
  ));
  if (!fields.length) return;
  const snapshot = JSON.stringify({ readAt: receipt.readRecordAt, fields });
  return snapshot.length <= MAX_APPROVED_READ_VALUES ? snapshot : undefined;
}
