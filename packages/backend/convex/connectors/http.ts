import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { httpAction as publicHttpAction } from "../_generated/server";
import { isAccessDenial } from "../membership/accessGate";
import { callbackHtml } from "../mcpOAuthFlow";
import { callbackVerifierEnabled, requireComposioClient } from "./composioApi";
import { currentInstall } from "./rows";
import {
  checkCallback,
  parseConnectorEvent,
  statusFromAccount,
  verifyWebhookSignature,
} from "./state";

/**
 * Where Composio's hosted sign-in sends the popup back. Unauthenticated, so
 * nothing in the query is trusted on its own: the attempt id (random, minted
 * for the row owner, good for one callback) and the connected account id
 * must match the attempt stored when the link was minted, and Composio itself
 * must list that account ACTIVE for the row owner and this toolkit.
 *
 * Because it is unauthenticated, this route never makes a destructive
 * provider call for an ended seat: it connects nothing, spends the attempt
 * and leaves any orphaned Composio account to the owner or a later job.
 *
 * A superseded callback (its attempt id no longer matches the row, or the
 * attempt was already spent) is refused without touching the row. Its
 * account may be ACTIVE at Composio, but the row's execution session is
 * pinned to the committed account (flow.pinSession) and "never falls back to
 * another one" (https://docs.composio.dev/docs/authentication/session-cant-find-account),
 * and an unpinned row isn't used at all (state.isComposioReady). So the
 * refused account can't reach the row, and letting an unverified caller
 * close the row would only hand out a denial of service.
 */
export const composioCallback = publicHttpAction(async (ctx, request) => {
  const respond = (payload: { ok: boolean; error?: string; name?: string }) =>
    new Response(callbackHtml(payload), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

  // With Composio's verifier on, connections finish on the signed-in
  // /connectors/verify page instead (flow.completeVerifiedAuth).
  if (callbackVerifierEnabled()) {
    return respond({
      ok: false,
      error: "Finish connecting from the FES AI window you started in.",
    });
  }

  const query = new URL(request.url).searchParams;
  let row: Doc<"mcpServers"> | null = null;
  try {
    const serverId = query.get("server");
    if (serverId) {
      row = await ctx.runQuery(internal.connectors.rows.getRow, {
        serverId: serverId as Id<"mcpServers">,
      });
    }
  } catch {
    // A malformed id is just another mismatch.
  }

  const check = checkCallback(
    row?.composio,
    {
      attemptId: query.get("attempt"),
      status: query.get("status"),
      connectedAccountId: query.get("connected_account_id"),
    },
    Date.now(),
  );
  const install = currentInstall(row);
  if (!check.ok || !row || !install) {
    return respond({ ok: false, error: check.ok ? undefined : check.error });
  }
  // Every connect write re-checks the row owner's seat (connectors/rows.ts).
  const ACCESS_ENDED = "Your FES AI access has ended, so this connection wasn't finished.";
  const STALE = "This connection changed while you were signing in. Try connecting again.";
  const spend = await ctx.runMutation(internal.connectors.rows.useAttempt, {
    serverId: row._id,
    attemptId: check.attemptId,
  });
  if (spend.status === "access-ended") return respond({ ok: false, error: ACCESS_ENDED });
  if (spend.status !== "fresh") {
    return respond({
      ok: false,
      error: "This connect link doesn't match a pending connection.",
    });
  }

  // A refused sign-in after the spend: queue cleanup of the account stored
  // on the spent attempt (rows.cleanupSpentAttempt). Never an inline delete.
  const queueCleanup = async () => {
    try {
      await ctx.runMutation(internal.connectors.rows.cleanupSpentAttempt, {
        serverId: row._id,
        attemptId: check.attemptId,
        connectedAccountId: spend.connectedAccountId,
        userId: row.userId,
        ...(spend.baselineAccountId ? { baselineAccountId: spend.baselineAccountId } : {}),
      });
    } catch (error) {
      console.warn("[connectors] couldn't queue cleanup for a refused sign-in", error);
    }
  };

  try {
    const client = requireComposioClient();
    const account = await client.getConnectedAccount(check.connectedAccountId);
    const sameToolkit = !account.toolkit || account.toolkit === install.toolkit;
    if (account.status !== "ACTIVE" || !sameToolkit) {
      const error = sameToolkit
        ? "The sign-in didn't finish. Try connecting again."
        : "This connect link doesn't match a pending connection.";
      if (statusFromAccount(account.status) === "error" || !sameToolkit) {
        await ctx.runMutation(internal.connectors.rows.markError, {
          serverId: row._id,
          attemptId: check.attemptId,
          error,
        });
      }
      return respond({ ok: false, error });
    }

    const owned = await client.isOwnedActiveAccount({
      id: check.connectedAccountId,
      userId: row.userId,
      toolkit: install.toolkit,
    });
    if (!owned) {
      const error = "This connect link doesn't match a pending connection.";
      await ctx.runMutation(internal.connectors.rows.markError, {
        serverId: row._id,
        attemptId: check.attemptId,
        error,
      });
      return respond({ ok: false, error });
    }

    const marked = await ctx.runMutation(
      internal.connectors.rows.markConnected,
      {
        serverId: row._id,
        attemptId: check.attemptId,
        connectedAccountId: check.connectedAccountId,
      },
    );
    // Access ended at markConnected: it already spent the attempt, queued
    // cleanup and failed the row closed in its own transaction.
    if (marked.status === "access-ended") return respond({ ok: false, error: ACCESS_ENDED });
    if (marked.status !== "connected") {
      await queueCleanup();
      return respond({ ok: false, error: STALE });
    }
    // A reconnect's superseded account was queued for deletion by
    // markConnected, in the transaction that flipped the row.
    return respond({ ok: true, name: row.name });
  } catch (error) {
    // Seat ended between spending the attempt and connecting: connect
    // nothing and make no provider call.
    if (isAccessDenial(error)) {
      await queueCleanup();
      return respond({ ok: false, error: ACCESS_ENDED });
    }
    return respond({
      ok: false,
      error:
        error instanceof Error ? error.message : "Couldn't verify the sign-in.",
    });
  }
});

/**
 * Composio's project webhook. Verifies the signature (COMPOSIO_WEBHOOK_SECRET)
 * and turns `composio.connected_account.expired` into "Needs reconnect".
 * Other event types are acknowledged and ignored, and so is a redelivered
 * webhook id.
 */
export const composioWebhook = publicHttpAction(async (ctx, request) => {
  const secret = process.env.COMPOSIO_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return new Response("Composio webhooks are not set up.", { status: 503 });
  }
  const rawBody = await request.text();
  const valid = await verifyWebhookSignature(
    secret,
    {
      id: request.headers.get("webhook-id"),
      timestamp: request.headers.get("webhook-timestamp"),
      signature: request.headers.get("webhook-signature"),
    },
    rawBody,
    Date.now(),
  );
  if (!valid) return new Response("Invalid signature.", { status: 401 });

  const event = parseConnectorEvent(rawBody);
  if (!event) return new Response("Unreadable event.", { status: 400 });
  // The signature check guarantees the id header is present.
  await ctx.runMutation(internal.connectors.webhooks.applyEvent, {
    webhookId: request.headers.get("webhook-id")!,
    type: event.type,
    connectedAccountId: event.connectedAccountId,
  });
  return new Response(null, { status: 204 });
});
