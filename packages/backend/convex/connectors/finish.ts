import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { isAccessDenial } from "../membership/accessGate";
import { action, requireUserId } from "../membership/guard";
import { requireComposioClient } from "./composioApi";
import { connectorErrorText, SIGN_IN_NOT_FINISHED } from "./errors";
import { newAttemptId } from "./flow";
import { currentInstall } from "./rows";
import { checkCallback, statusFromAccount, type CallbackParams } from "./state";
import type { ComposioInstall } from "./validators";

// The last step of a connection whose browser comes back to our own callback
// (http.ts) and not to Composio's identity check (flow.completeVerifiedAuth).

const NO_MATCH = "This connect link doesn't match a pending connection.";
const ACCESS_ENDED = "Your FES AI access has ended, so this connection wasn't finished.";
const STALE = "This connection changed while you were signing in. Try connecting again.";
const UNCONFIRMED =
  "We couldn't confirm who signed in, so nothing was connected. Ask your workspace admin for help.";

/** How the ids start that handOver gives the app's page. */
const HANDED_OVER = "page_";

/** A connection this link may finish, and the sign-in it belongs to. */
type Pending = {
  ok: true;
  row: Doc<"mcpServers">;
  install: ComposioInstall;
  attemptId: string;
  connectedAccountId: string;
};
type Refused = { ok: false; error: string };

const refuse = (error: string): Refused => ({ ok: false, error });

/** Match what came back in an address against the sign-in stored on the row. */
export async function pendingConnection(
  ctx: ActionCtx,
  { serverId, ...params }: CallbackParams & { serverId: string | null },
): Promise<Pending | Refused> {
  let row: Doc<"mcpServers"> | null = null;
  try {
    if (serverId) {
      row = await ctx.runQuery(internal.connectors.rows.getRow, {
        serverId: serverId as Id<"mcpServers">,
      });
    }
  } catch {
    // A malformed id is just another mismatch.
  }
  const install = currentInstall(row);
  const check = checkCallback(row?.composio, params, Date.now());
  if (!check.ok) return check;
  if (!row || !install) return refuse(NO_MATCH);
  return { ...check, row, install };
}

/**
 * Hand a connection over to the browser that came back, once Composio has the
 * key. The link is spent first, and the attempt goes on under a new id that
 * only this browser is told, so only this browser can finish. Without a key,
 * or while Composio is down, the attempt closes and its account is deleted
 * (rows.markError).
 */
export async function handOver(
  ctx: ActionCtx,
  { row, attemptId, connectedAccountId }: Pending,
): Promise<{ ok: true; attemptId: string } | Refused> {
  const nextId = HANDED_OVER + newAttemptId();
  const spend = await ctx.runMutation(internal.connectors.rows.useAttempt, {
    serverId: row._id,
    attemptId,
    nextId,
  });
  if (spend.status === "access-ended") return refuse(ACCESS_ENDED);
  if (spend.status !== "fresh") return refuse(NO_MATCH);

  let error = SIGN_IN_NOT_FINISHED;
  try {
    const account = await requireComposioClient().getConnectedAccount(connectedAccountId);
    if (account.status === "ACTIVE") return { ok: true, attemptId: nextId };
  } catch (reason) {
    error = connectorErrorText(reason, SIGN_IN_NOT_FINISHED);
  }
  await ctx.runMutation(internal.connectors.rows.markError, {
    serverId: row._id,
    attemptId: nextId,
    error,
  });
  return refuse(error);
}

/**
 * Connect the account a sign-in made, once: the attempt is spent before
 * Composio is asked, and Composio itself must list the account ACTIVE for the
 * row's owner and this app. Every connect write re-checks the owner's seat
 * (rows.ts).
 *
 * `signedIn` means the person who started is on the app's page. An account
 * that signed in at a provider is refused there, because Composio's identity
 * check should have held it. Pressing Connect again meanwhile leaves a
 * connection that works alone, as in flow.completeVerifiedAuth.
 */
export async function connectPending(
  ctx: ActionCtx,
  { row, install, attemptId, connectedAccountId }: Pending,
  { signedIn = false } = {},
): Promise<{ ok: true; name: string } | Refused> {
  const spend = await ctx.runMutation(internal.connectors.rows.useAttempt, {
    serverId: row._id,
    attemptId,
  });
  if (spend.status === "access-ended") return refuse(ACCESS_ENDED);
  if (spend.status !== "fresh") return refuse(NO_MATCH);

  // A refused sign-in after the spend: queue cleanup of the account stored
  // on the spent attempt (rows.cleanupSpentAttempt). Never an inline delete.
  const queueCleanup = async () => {
    try {
      await ctx.runMutation(internal.connectors.rows.cleanupSpentAttempt, {
        serverId: row._id,
        attemptId,
        connectedAccountId: spend.connectedAccountId,
        userId: row.userId,
        ...(spend.baselineAccountId && !signedIn ? { baselineAccountId: spend.baselineAccountId } : {}),
      });
    } catch (error) {
      console.warn("[connectors] couldn't queue cleanup for a refused sign-in", error);
    }
  };
  const fail = async (error: string) => {
    await ctx.runMutation(internal.connectors.rows.markError, {
      serverId: row._id,
      attemptId,
      error,
    });
    return refuse(error);
  };

  try {
    const client = requireComposioClient();
    const account = await client.getConnectedAccount(connectedAccountId);
    if (account.toolkit && account.toolkit !== install.toolkit) return await fail(NO_MATCH);
    if (account.status !== "ACTIVE") {
      return statusFromAccount(account.status) === "error"
        ? await fail(SIGN_IN_NOT_FINISHED)
        : refuse(SIGN_IN_NOT_FINISHED);
    }
    if (signedIn && !account.pastedKey) return await fail(UNCONFIRMED);

    const owned = await client.isOwnedActiveAccount({
      id: connectedAccountId,
      userId: row.userId,
      toolkit: install.toolkit,
    });
    if (!owned) return await fail(NO_MATCH);

    const marked = await ctx.runMutation(internal.connectors.rows.markConnected, {
      serverId: row._id,
      attemptId,
      connectedAccountId,
    });
    // Access ended at markConnected: it already spent the attempt, queued
    // cleanup and failed the row closed in its own transaction.
    if (marked.status === "access-ended") return refuse(ACCESS_ENDED);
    if (marked.status !== "connected") {
      await queueCleanup();
      return refuse(STALE);
    }
    // A reconnect's superseded account was queued for deletion by
    // markConnected, in the transaction that flipped the row.
    return { ok: true, name: row.name };
  } catch (error) {
    // Seat ended between spending the attempt and connecting: connect
    // nothing and make no provider call.
    if (isAccessDenial(error)) {
      await queueCleanup();
      return refuse(ACCESS_ENDED);
    }
    return refuse(connectorErrorText(error, SIGN_IN_NOT_FINISHED));
  }
}

/**
 * The app's /connectors/verify page, for an app that takes a pasted key.
 * Composio's identity check only covers sign-ins at a provider, so this one
 * comes back to our callback, which can't tell who is there and hands over to
 * that page (handOver). Only the person who started the connection can finish
 * it. When somebody else with a seat is signed in, it closes and the account
 * they made is deleted. When nobody is, or they have no seat, it can't be
 * finished any more, and rows.closeUnfinished deletes the account. That
 * happens sooner when the person who started tries again or removes the app.
 */
export const finishConnection = action({
  args: { serverId: v.string(), attemptId: v.string() },
  handler: async (ctx, { serverId, attemptId }): Promise<{ name: string }> => {
    const userId = await requireUserId(ctx);
    if (!attemptId.startsWith(HANDED_OVER)) throw new ConvexError(NO_MATCH);
    const pending = await pendingConnection(ctx, {
      serverId,
      attemptId,
      status: null,
      connectedAccountId: null,
    });
    if (!pending.ok) throw new ConvexError(pending.error);
    if (pending.row.userId !== userId) {
      await ctx.runMutation(internal.connectors.rows.markError, {
        serverId: pending.row._id,
        attemptId,
        error: "This sign-in came back to a different FES AI account. Try connecting again.",
      });
      throw new ConvexError("Someone else started this connection, so nothing was connected.");
    }
    const result = await connectPending(ctx, pending, { signedIn: true });
    if (!result.ok) throw new ConvexError(result.error);
    return { name: result.name };
  },
});
