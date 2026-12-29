import { ConvexError, v } from "convex/values";

import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { isRecordConnection } from "./appRecords/connection";
import { mutation, query, requireUserId } from "./membership/guard";
import { MAX_MCP_SERVERS_PER_USER } from "./mcpServers";
import { newChatCompany } from "./sharing/chatCompany";
import { refuseWhenTurnedOff } from "./workspaceModules";
import {
  appRecordInput,
  normalizeRecordDetails,
  recordHttpsUrl,
  type AppRecord,
  type AppRecordInput,
} from "./appRecords/value";

type Review =
  | { ok: true; serverId: Id<"mcpServers">; serverName: string; record: Omit<AppRecord, "serverId"> }
  | { ok: false; reason: string };

async function reviewRecord(ctx: QueryCtx, userId: string, input: AppRecordInput): Promise<Review> {
  await refuseWhenTurnedOff(ctx, userId, "integrations");
  const endpoint = recordHttpsUrl(input.endpoint);
  const record = normalizeRecordDetails(input);
  if (!record || !endpoint || endpoint.search || endpoint.hash) {
    return { ok: false, reason: "This record link is incomplete or invalid." };
  }
  if (recordHttpsUrl(record.url)?.origin !== endpoint.origin) {
    return { ok: false, reason: "The record link doesn't match the connected app's address." };
  }
  const servers = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_MCP_SERVERS_PER_USER + 1);
  if (servers.length > MAX_MCP_SERVERS_PER_USER) {
    return { ok: false, reason: "There are too many connections to review this record. Check your integrations and try again." };
  }
  const matches = servers.filter((server) => isRecordConnection(server) && recordHttpsUrl(server.url)?.href === endpoint.href);
  const server = matches.length === 1 ? matches[0] : null;
  if (!server) {
    return {
      ok: false,
      reason: matches.length > 1
        ? "More than one connection matches this address. Leave only one enabled and try again."
        : "You don't have an active connection to this app. Check your integrations and try again.",
    };
  }
  return { ok: true, serverId: server._id, serverName: server.name, record: { ...record, endpoint: endpoint.href } };
}

export const preview = query({
  args: { record: appRecordInput },
  handler: async (ctx, { record }) => reviewRecord(ctx, await requireUserId(ctx), record),
});

export const openFromRecord = mutation({
  args: { record: appRecordInput, serverId: v.id("mcpServers") },
  handler: async (ctx, { record, serverId }) => {
    const userId = await requireUserId(ctx);
    const reviewed = await reviewRecord(ctx, userId, record);
    if (!reviewed.ok) throw new ConvexError(reviewed.reason);
    if (reviewed.serverId !== serverId) {
      throw new ConvexError("The app connection changed. Review the record again.");
    }
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: "New chat",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      ...(await newChatCompany(ctx, userId)),
      appRecord: { kind: "record", value: { serverId, ...reviewed.record } },
    });
    return { threadId };
  },
});
