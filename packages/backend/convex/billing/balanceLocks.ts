import { readJsonCapped } from "../inference/urlSafety";

const API = "https://api.useautumn.com/v1";
const REQUEST_TIMEOUT_MS = 4_000;

export class BalanceUnavailable extends Error {}

async function post(
  secretKey: string,
  endpoint: "check" | "balances.finalize",
  idempotencyKey: string | null,
  payload: Record<string, unknown>,
) {
  const response = await fetch(`${API}/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      "x-api-version": "2.8.0",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return response;
}

export async function lockBalance(
  secretKey: string,
  args: {
    customerId: string;
    featureId: "ai_cost" | "extra_usage" | "messages";
    amount: number;
    lockId: string;
    expiresAt: number;
  },
) {
  const response = await post(secretKey, "check", args.lockId, {
    customer_id: args.customerId,
    feature_id: args.featureId,
    required_balance: args.amount,
    send_event: true,
    lock: {
      enabled: true,
      lock_id: args.lockId,
      expires_at: args.expiresAt,
      overage_behavior: "reject",
    },
  });
  if (response.status !== 200) throw new BalanceUnavailable("Billing could not confirm a balance hold.");
  const body = await readJsonCapped(response);
  if (body && typeof body === "object" && "allowed" in body && typeof body.allowed === "boolean") {
    return body.allowed;
  }
  throw new BalanceUnavailable("Billing returned an incomplete balance check.");
}

export async function releaseBalanceLock(
  secretKey: string,
  customerId: string,
  lock: { lockId: string; expiresAt: number },
) {
  const response = await post(secretKey, "balances.finalize", null, {
    customer_id: customerId,
    lock_id: lock.lockId,
    action: "release",
  });
  const body = await readJsonCapped(response);
  if (body && typeof body === "object") {
    if (response.status === 200 && "success" in body && body.success === true) return;
    if (
      response.status === 400 &&
      "code" in body && body.code === "invalid_request" &&
      "message" in body && body.message === `Lock not found for ID: ${lock.lockId}`
    ) return;
  }
  throw new BalanceUnavailable("Billing could not confirm the release.");
}
