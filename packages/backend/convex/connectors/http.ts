import { internal } from "../_generated/api";
import { httpAction as publicHttpAction } from "../_generated/server";
import { callbackHtml } from "../mcpOAuthFlow";
import { siteUrl } from "../site";
import { callbackVerifierEnabled } from "./composioApi";
import { connectPending, handOver, pendingConnection } from "./finish";
import { parseConnectorEvent, verifyWebhookSignature } from "./state";

/**
 * Where Composio's hosted sign-in sends the popup back. Unauthenticated, so
 * nothing in the query is trusted on its own: the attempt id (random, minted
 * for the row owner, good for one callback) and the connected account id
 * must match the attempt stored when the link was minted, and Composio itself
 * must list that account ACTIVE for the row owner and this toolkit.
 *
 * With Composio's identity check on, only apps that take a pasted key come
 * back here (a sign-in at a provider goes to flow.completeVerifiedAuth). This
 * route then finishes nothing: it hands over to this browser (finish.handOver)
 * and sends it to the app's /connectors/verify page, which finishes for the
 * person signed in there (finish.finishConnection). The values go after the
 * `#`, as in mcpOAuthFlow.finishInApp.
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

  const query = new URL(request.url).searchParams;
  const pending = await pendingConnection(ctx, {
    serverId: query.get("server"),
    attemptId: query.get("attempt"),
    status: query.get("status"),
    connectedAccountId: query.get("connected_account_id"),
  });
  if (!pending.ok) return respond(pending);
  if (!callbackVerifierEnabled()) return respond(await connectPending(ctx, pending));

  const handed = await handOver(ctx, pending);
  if (!handed.ok) return respond(handed);
  const passedOn = new URLSearchParams({
    flow: "connector",
    server: pending.row._id,
    attempt: handed.attemptId,
  });
  return new Response(null, {
    status: 302,
    headers: { Location: `${siteUrl()}/connectors/verify#${passedOn}` },
  });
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
