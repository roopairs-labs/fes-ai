import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalQuery, type ActionCtx, type QueryCtx } from "../_generated/server";
import { mcpServerRevision } from "../agentKit/binding";
import { McpCallRefusedError } from "../inference/mcp";
import { retryTransient } from "../inference/transient";
import type { AccessGate } from "../membership/accessGate";
import { isTurnedOff } from "../workspaceModules";
import { isComposioReady } from "./state";

/* A reply, a live chart and a connection test hold a connection's address and
   keys in memory while they run. The connection can end meanwhile, and its
   owner can be let in somewhere else by the time the next request goes out, so
   their access alone doesn't say whether it may still be used. */

/** The connector row a request is for is still that row: same owner, same
 *  config revision, still enabled and ready to use, and Integrations still on
 *  for its owner. */
export async function connectorStillCurrent(
  ctx: QueryCtx,
  userId: string,
  serverId: Id<"mcpServers">,
  revision: string,
): Promise<boolean> {
  const server = await ctx.db.get(serverId);
  return (
    !!server &&
    server.userId === userId &&
    server.enabled &&
    isComposioReady(server) &&
    (await mcpServerRevision(server)) === revision &&
    !(await isTurnedOff(ctx, userId, "integrations"))
  );
}

/** Which of these connections this person can still use. One without a
 *  revision only has to be there: a paused server can be tested. */
export const usableNow = internalQuery({
  args: {
    userId: v.string(),
    servers: v.array(v.object({ id: v.id("mcpServers"), revision: v.optional(v.string()) })),
  },
  returns: v.array(v.id("mcpServers")),
  handler: async (ctx, { userId, servers }) => {
    const usable = await Promise.all(
      servers.map(async ({ id, revision }) =>
        revision === undefined
          ? (await ctx.db.get(id))?.userId === userId
          : await connectorStillCurrent(ctx, userId, id, revision),
      ),
    );
    return servers.flatMap(({ id }, index) => (usable[index] ? [id] : []));
  },
});

type Ctx = Pick<ActionCtx, "runQuery">;
type Server = { id: string; revision?: string };

/** The ones of these servers that can still be used. */
export async function onlyConnected<T extends Server>(ctx: Ctx, userId: string, servers: T[]): Promise<T[]> {
  const asked = servers.map(({ id, revision }) => ({ id: id as Id<"mcpServers">, revision }));
  const usable: string[] = await retryTransient(() =>
    ctx.runQuery(internal.connectors.stillConnected.usableNow, { userId, servers: asked }),
  );
  return servers.filter(({ id }) => usable.includes(id));
}

/**
 * What to ask right before each request to a server, or without one about the
 * person's access alone. False when that has ended. Throws McpCallRefusedError
 * when the connection has, so only this app is left out and the reply goes on.
 */
export function connectionCheck(ctx: Ctx, access: AccessGate, userId: string) {
  return async (server?: Partial<Server> & { name: string }): Promise<boolean> => {
    if (!server?.id) return await access.allowed();
    const { id, revision, name } = server;
    const [allowed, connected] = await Promise.all([
      access.allowed(),
      onlyConnected(ctx, userId, [{ id, revision }]),
    ]);
    if (!allowed) return false;
    if (connected.length === 0) {
      throw new McpCallRefusedError({
        reason: `${name} was disconnected, paused or changed.`,
        message: `${name} was disconnected, paused or changed while this reply was running, so nothing more was sent to it. Tell the user. They can check it on the Integrations page, then ask again.`,
      });
    }
    return true;
  };
}
