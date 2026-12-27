import { readTextCapped } from "../inference/urlSafety";
import {
  safeZincCode,
  toSnapshot,
  zincOrderListWireSchema,
  zincOrderWireSchema,
} from "./zincSnapshot";
import {
  ZincError,
  type ZincOrderIntent,
  type ZincOrderSnapshot,
  type ZincPlacement,
} from "./zincTypes";

/* Zinc test-mode transport: create and track orders in Zinc's sandbox.
   It refuses live keys outright and never sends X-Test-Mode, so it can't
   reach a live wallet. There is no live transport; see
   docs/fes/zinc-integration.md for what a live one would need.

   Idempotency follows Zinc's docs: the caller's key goes in the
   Idempotency-Key header and the body, and is also stored as
   metadata.fes_intent_key. Zinc's 409 replay names the key, not the order
   (seen in the sandbox, unlike the OpenAPI text), so recovery finds the
   order by that metadata. */

const ZINC_API = "https://api.zinc.com";
const INTENT_KEY = "fes_intent_key";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_ATTEMPTS = 3;

export type ZincSandboxConfig = {
  /** A zn_test_ key. Held in memory only; never logged or returned. */
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

type Reply = { status: number; body: unknown };

export type ZincSandboxClient = {
  send(method: "GET" | "POST", path: string, body?: object, key?: string): Promise<Reply>;
};

export function createZincSandboxClient(config: ZincSandboxConfig): ZincSandboxClient {
  const apiKey = config.apiKey.trim();
  if (apiKey.startsWith("zn_live_")) {
    throw new ZincError(
      "live_mode_unsupported",
      "Live Zinc keys aren't supported here. Only Zinc test mode is wired up.",
    );
  }
  if (!/^zn_test_[A-Za-z0-9_-]+$/.test(apiKey)) {
    throw new ZincError("invalid_key", "That isn't a Zinc test-mode API key.");
  }
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = Math.max(1, config.maxAttempts ?? DEFAULT_ATTEMPTS);
  const sleep = config.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  const once = async (
    method: string,
    path: string,
    body?: object,
    key?: string,
  ): Promise<Reply> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${ZINC_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await readTextCapped(response);
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: response.status, body: parsed };
    } catch {
      throw controller.signal.aborted
        ? new ZincError("timeout", "Zinc took too long to answer.")
        : new ZincError("unreachable", "Couldn't reach Zinc.");
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    /* Retries only what Zinc's idempotency guide calls transient (network,
       timeouts, 429, 5xx), always with the same key and request. */
    async send(method, path, body, key) {
      let last: ZincError | null = null;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
        try {
          const reply = await once(method, path, body, key);
          if (reply.status !== 429 && reply.status < 500) return reply;
          last = httpError(reply);
        } catch (error) {
          if (!(error instanceof ZincError)) throw error;
          last = error;
        }
      }
      throw last ?? new ZincError("unreachable", "Couldn't reach Zinc.");
    },
  };
}

function zincCodeOf(body: unknown): string | undefined {
  const record = (body ?? {}) as { error?: { code?: unknown }; code?: unknown };
  return safeZincCode(record.error?.code ?? record.code);
}

export function httpError({ status, body }: Reply): ZincError {
  const code = zincCodeOf(body);
  if (status === 401 || status === 403) {
    return new ZincError("unauthorized", "Zinc didn't accept the test key.", code);
  }
  if (status === 402 || code === "insufficient_funds") {
    return new ZincError("insufficient_funds", "The Zinc test wallet can't cover this order.", code);
  }
  if (status === 404) return new ZincError("not_found", "Zinc has no such order.", code);
  if (status === 422) {
    return new ZincError("invalid_intent", "Zinc says the order request is invalid.", code);
  }
  if (status === 429) return new ZincError("rate_limited", "Zinc is rate limiting us.", code);
  if (status >= 500) return new ZincError("server", "Zinc had a problem on its side.", code);
  return new ZincError("rejected", "Zinc turned down this order.", code);
}

function readOrder(body: unknown): ZincOrderSnapshot {
  const parsed = zincOrderWireSchema.safeParse(body);
  if (!parsed.success) {
    throw new ZincError("bad_response", "Zinc sent an order we couldn't read.");
  }
  /* A sandbox route must come back on a Zinc sandbox account, never a saved login. */
  if (parsed.data.retailer_credentials_id) {
    throw new ZincError("account_mismatch", "Zinc placed this order on an unexpected account.");
  }
  return toSnapshot(parsed.data);
}

export async function getZincOrder(
  client: ZincSandboxClient,
  zincOrderId: string,
): Promise<ZincOrderSnapshot> {
  if (!/^[0-9a-f-]{36}$/i.test(zincOrderId)) {
    throw new ZincError("invalid_intent", "That isn't a Zinc order id.");
  }
  const reply = await client.send("GET", `/orders/${zincOrderId}`);
  if (reply.status !== 200) throw httpError(reply);
  return readOrder(reply.body);
}

export async function findZincOrderByIntent(
  client: ZincSandboxClient,
  idempotencyKey: string,
): Promise<ZincOrderSnapshot | null> {
  const query = new URLSearchParams({
    metadata_key: INTENT_KEY,
    metadata_value: idempotencyKey,
    limit: "2",
  });
  const reply = await client.send("GET", `/orders?${query}`);
  if (reply.status !== 200) throw httpError(reply);
  const parsed = zincOrderListWireSchema.safeParse(reply.body);
  if (!parsed.success) {
    throw new ZincError("bad_response", "Zinc sent an order list we couldn't read.");
  }
  const matches = parsed.data.orders.filter(
    (order) => order.metadata?.[INTENT_KEY] === idempotencyKey,
  );
  if (matches.length > 1) {
    throw new ZincError("bad_response", "Zinc has more than one order for one key.");
  }
  return matches[0] ? getZincOrder(client, matches[0].id) : null;
}

export async function placeZincOrder(
  client: ZincSandboxClient,
  intent: ZincOrderIntent,
): Promise<ZincPlacement> {
  const body = orderBody(intent);
  const key = intent.idempotencyKey;
  const placement = (outcome: "created" | "recovered", order: ZincOrderSnapshot) =>
    ({ mode: "test", placedOn: "zinc_sandbox_account", outcome, order }) as const;
  const recover = async (): Promise<ZincPlacement> => {
    const found = await findZincOrderByIntent(client, key).catch((error) => {
      if (error instanceof ZincError && error.retryable) return null;
      throw error;
    });
    if (!found) {
      throw new ZincError(
        "submission_unconfirmed",
        "Zinc hasn't confirmed this order yet. Try again later with the same key.",
      );
    }
    return placement("recovered", found);
  };

  let reply: Reply;
  try {
    reply = await client.send("POST", "/orders", body, key);
  } catch (error) {
    if (error instanceof ZincError && error.retryable) return recover();
    throw error;
  }
  if (reply.status === 200 || reply.status === 201) {
    return placement("created", readOrder(reply.body));
  }
  if (reply.status === 409 && zincCodeOf(reply.body) === "already_exists") {
    return recover();
  }
  throw httpError(reply);
}

export function newZincIdempotencyKey(): string {
  return crypto.randomUUID();
}

function orderBody(intent: ZincOrderIntent): object {
  const problem = intentProblem(intent);
  if (problem) {
    throw new ZincError("invalid_intent", `The order request is invalid: ${problem}.`);
  }
  const a = intent.shippingAddress;
  return {
    products: intent.products.map((p) => ({
      url: p.url,
      quantity: p.quantity,
      ...(p.variant?.length ? { variant: p.variant } : {}),
    })),
    shipping_address: {
      first_name: a.firstName,
      last_name: a.lastName,
      address_line1: a.addressLine1,
      ...(a.addressLine2 ? { address_line2: a.addressLine2 } : {}),
      city: a.city,
      ...(a.state ? { state: a.state } : {}),
      postal_code: a.postalCode,
      phone_number: a.phoneNumber,
      country: a.country.toUpperCase(),
    },
    max_price: intent.maxPriceCents,
    idempotency_key: intent.idempotencyKey,
    metadata: { [INTENT_KEY]: intent.idempotencyKey },
    ...(intent.poNumber ? { po_number: intent.poNumber } : {}),
  };
}

/** Limits from Zinc's OpenAPI (2026-12-23). Returns the first problem, or null. */
function intentProblem(intent: ZincOrderIntent): string | null {
  if (intent.account?.kind !== "zinc_sandbox") return "only the zinc_sandbox account route exists";
  if (!/^[\x21-\x7e]{1,36}$/.test(intent.idempotencyKey)) return "idempotencyKey";
  if (!Number.isInteger(intent.maxPriceCents) || intent.maxPriceCents < 0) return "maxPriceCents";
  if (intent.products.length === 0) return "products";
  for (const p of intent.products) {
    if (!/^https:\/\/\S+$/.test(p.url)) return "product url";
    if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > 100) return "quantity";
  }
  const a = intent.shippingAddress;
  for (const field of ["firstName", "lastName", "addressLine1", "city", "postalCode", "phoneNumber"] as const) {
    if (!a[field]?.trim()) return `shippingAddress.${field}`;
  }
  if (a.addressLine1.length > 60 || (a.addressLine2?.length ?? 0) > 60) return "address line over 60 characters";
  if (!/^[A-Za-z]{2}$/.test(a.country)) return "shippingAddress.country";
  if (a.country.toUpperCase() === "US" && !/^\d{5}(-\d{4})?$/.test(a.postalCode)) return "shippingAddress.postalCode";
  return null;
}
