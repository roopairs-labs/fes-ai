import type { ComposioAccountStatus } from "./composioApi";
import type {
  ComposioInstall,
  ConnectorStatus,
  LegacyComposioInstall,
} from "./validators";

// Pure connector logic: no Convex, no network. Everything here is what the
// tests pin down, so the actions around it stay thin.

/** A hosted sign-in older than this can't be completed any more. */
export const ATTEMPT_TTL_MS = 30 * 60 * 1000;

/** One older than this is closed (rows.closeUnfinished). An action runs for
 *  ten minutes at most, so a sign-in that came back just in time is done. */
export const ATTEMPT_CLOSE_MS = ATTEMPT_TTL_MS + 10 * 60 * 1000;

/** Composio's signature tolerance (the SDK's default), in seconds. */
export const WEBHOOK_TOLERANCE_S = 300;

export type StoredComposio = ComposioInstall | LegacyComposioInstall;

export function isLegacyComposio(
  value: StoredComposio,
): value is LegacyComposioInstall {
  return !("status" in value);
}

/** Status of a stored row, reading pre-migration rows the way they behaved. */
export function composioStatus(value: StoredComposio): ConnectorStatus {
  if (!isLegacyComposio(value)) return value.status;
  return value.connected ? "connected" : "pending";
}

/**
 * Whether a connected row's execution session is pinned to its committed
 * account. A session without `connected_accounts` uses the user's newest
 * ACTIVE account for the toolkit, including one a refused or abandoned
 * sign-in activated, so a row with a committed account counts only once
 * rows.setPinnedSession recorded a session pinned to exactly that account.
 * No-auth rows have no account to pin. Pre-session rows can't be pinned
 * until connectors/migrate:legacyRows has moved them.
 */
export function isPinnedToCommittedAccount(value: StoredComposio): boolean {
  if (!value.connectedAccountId) return true;
  if (isLegacyComposio(value)) return false;
  return value.pinnedAccountId === value.connectedAccountId && value.sessionId !== undefined;
}

/** A connected row whose session still needs pinning (flow.pinSession). */
export function needsPin(value: StoredComposio): boolean {
  return (
    !isLegacyComposio(value) &&
    value.status === "connected" &&
    !isPinnedToCommittedAccount(value)
  );
}

/**
 * Whether the model may call this row: non-Composio rows always pass. A
 * Composio row must be connected and, when it has an account, run on a
 * session pinned to it (fail closed: an unpinned row waits for pinSession).
 */
export function isComposioReady(row: { composio?: StoredComposio }): boolean {
  return (
    !row.composio ||
    (composioStatus(row.composio) === "connected" &&
      isPinnedToCommittedAccount(row.composio))
  );
}

/**
 * Whether a confirmed revoke reports every grant subject killed. Composio's
 * revoke is best effort per provider: "Always read `revoked_tokens` to
 * confirm which subjects were affected; do not assume both `access_token`
 * and `refresh_token` were revoked on every call" (changelog 2026-05-12,
 * "Revoke Is Best-Effort"). Full means a `credential`, or both OAuth
 * tokens; an empty list (already revoked, by a call we can't see) or one
 * token is not proof, so Settings asks the user to check the app.
 */
export function isFullRevoke(tokens: readonly string[]): boolean {
  return (
    tokens.includes("credential") ||
    (tokens.includes("access_token") && tokens.includes("refresh_token"))
  );
}

/** Map Composio's account status onto the three states Settings shows. */
export function statusFromAccount(
  status: ComposioAccountStatus,
): ConnectorStatus {
  switch (status) {
    case "ACTIVE":
      return "connected";
    case "EXPIRED":
    case "INACTIVE":
    case "REVOKED":
      return "needs_reconnect";
    case "INITIALIZING":
    case "INITIATED":
      return "pending";
    default:
      return "error";
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type CallbackParams = {
  attemptId: string | null;
  status: string | null;
  connectedAccountId: string | null;
};

export type CallbackCheck =
  | { ok: true; attemptId: string; connectedAccountId: string }
  | { ok: false; error: string };

/**
 * Match a hosted-flow callback against the attempt stored on the server.
 * Composio's docs say the query alone is "not proof of ownership", so the
 * attempt id (random, minted per click) and the connected account id that
 * Composio returned when we created the link must both match, and the
 * attempt must still be fresh. The caller then confirms ACTIVE with Composio.
 */
export function checkCallback(
  install: StoredComposio | undefined,
  params: CallbackParams,
  now: number,
): CallbackCheck {
  const mismatch = {
    ok: false as const,
    error: "This connect link doesn't match a pending connection.",
  };
  if (!install || isLegacyComposio(install) || !install.attempt) {
    return mismatch;
  }
  const { attempt } = install;
  if (!params.attemptId || !constantTimeEqual(params.attemptId, attempt.id)) {
    return mismatch;
  }
  if (attempt.usedAt !== undefined) return mismatch;
  if (
    params.connectedAccountId !== null &&
    params.connectedAccountId !== attempt.connectedAccountId
  ) {
    return mismatch;
  }
  if (now - attempt.startedAt > ATTEMPT_TTL_MS) {
    return {
      ok: false,
      error: "That sign-in link expired. Try connecting again.",
    };
  }
  if (params.status && params.status.toLowerCase() !== "success") {
    return {
      ok: false,
      error: "The sign-in didn't finish. Try connecting again.",
    };
  }
  return {
    ok: true,
    attemptId: attempt.id,
    connectedAccountId: attempt.connectedAccountId,
  };
}

function base64(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export type WebhookHeaders = {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
};

/**
 * Composio webhook signatures: base64 HMAC-SHA256 over
 * `${webhook-id}.${webhook-timestamp}.${rawBody}`, sent as `v1,<sig>`
 * (https://docs.composio.dev/docs/setting-up-triggers/subscribing-to-events.md).
 * Old timestamps are rejected to block replays.
 */
export async function verifyWebhookSignature(
  secret: string,
  headers: WebhookHeaders,
  rawBody: string,
  nowMs: number,
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) return false;
  if (Math.abs(nowMs / 1000 - sentAt) > WEBHOOK_TOLERANCE_S) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = base64(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`),
    ),
  );
  // The header may carry several space-separated `v1,<sig>` entries.
  return signature
    .split(" ")
    .map((part) => (part.includes(",") ? part.split(",")[1] : part))
    .some((received) => constantTimeEqual(expected, received ?? ""));
}

/** The pieces of a webhook event this app acts on. */
export type ConnectorEvent = {
  type: string;
  connectedAccountId: string | null;
};

export function parseConnectorEvent(rawBody: string): ConnectorEvent | null {
  try {
    const json = JSON.parse(rawBody) as {
      type?: unknown;
      data?: { id?: unknown };
    };
    if (typeof json.type !== "string") return null;
    return {
      type: json.type,
      connectedAccountId:
        typeof json.data?.id === "string" ? json.data.id : null,
    };
  } catch {
    return null;
  }
}
