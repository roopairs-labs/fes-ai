import { describe, expect, test } from "bun:test";

import {
  createZincSandboxClient,
  getZincOrder,
  placeZincOrder,
} from "../convex/procurement/zincSandbox";
import { ZincError, type ZincOrderIntent } from "../convex/procurement/zincTypes";

/* Unit tests against a scripted fetch. Response bodies copy shapes seen in
   Zinc's sandbox on 2026-12-24 (409 names the key, not the order; carrier
   in caps; timestamps without a zone). */

const KEY = "zn_test_unit_fixture";
const ORDER_ID = "d953029c-2f07-473c-98bc-9fda8751683d";
const INTENT_KEY = "unit-intent-0001";

const intent: ZincOrderIntent = {
  idempotencyKey: INTENT_KEY,
  account: { kind: "zinc_sandbox" },
  products: [{ url: "https://zinc.com/shop/products/test-success", quantity: 1 }],
  shippingAddress: {
    firstName: "Sandbox",
    lastName: "Agent",
    addressLine1: "101 Market St",
    city: "San Francisco",
    state: "CA",
    postalCode: "94105",
    phoneNumber: "4155552671",
    country: "US",
  },
  maxPriceCents: 2500,
};

function wireOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    status: "order_placed",
    items: [{ id: "i1", url: intent.products[0].url, quantity: 1, status: "shipped" }],
    shipping_address: { first_name: "Sandbox", phone_number: "4155552671" },
    metadata: { fes_intent_key: INTENT_KEY },
    created_by: "someone@example.com",
    retailer_credentials_id: null,
    job_result: { success: true, price_components: { total: 2400 } },
    merchant_order_ids: ["W12457314"],
    tracking_numbers: [
      {
        carrier: "USPS",
        tracking_number: "ZINC_TEST_123456789",
        status: "in_transit",
        delivery_proof_url: "https://proof.example/photo.jpg",
        checkpoints: [
          { checkpoint_time: "2026-12-24T07:18:51.577", status: "pending", message: "Label created" },
          { checkpoint_time: "2026-12-24T07:18:53.695", status: "in_transit", message: "In transit" },
        ],
      },
    ],
    created_at: "2026-12-24T07:18:46.996578",
    updated_at: "2026-12-24T07:18:53.000000",
    ...overrides,
  };
}

type Step = { status: number; body: unknown } | "drop";

function scripted(steps: Step[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const step = steps.shift();
    if (!step) throw new Error("unexpected call");
    if (step === "drop") throw new TypeError("connection reset");
    return new Response(JSON.stringify(step.body), { status: step.status });
  }) as unknown as typeof fetch;
  const client = createZincSandboxClient({
    apiKey: KEY,
    fetch: fakeFetch,
    sleep: async () => {},
  });
  return { client, calls };
}

describe("zinc sandbox client", () => {
  test("refuses live keys and non-test keys", () => {
    const live = () => createZincSandboxClient({ apiKey: "zn_live_abc" });
    expect(live).toThrow(ZincError);
    try {
      live();
    } catch (error) {
      expect((error as ZincError).code).toBe("live_mode_unsupported");
    }
    expect(() => createZincSandboxClient({ apiKey: "sk_abc" })).toThrow("test-mode");
  });

  test("creates with one key in header, body and metadata; never X-Test-Mode", async () => {
    const { client, calls } = scripted([{ status: 201, body: wireOrder({ status: "pending" }) }]);
    const placed = await placeZincOrder(client, intent);
    expect(placed).toMatchObject({ mode: "test", placedOn: "zinc_sandbox_account", outcome: "created" });
    expect(placed.order.status).toBe("queued");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe(INTENT_KEY);
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("x-test-mode");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.idempotency_key).toBe(INTENT_KEY);
    expect(body.metadata).toEqual({ fes_intent_key: INTENT_KEY });
    expect(body).not.toHaveProperty("retailer_credentials_id");
  });

  test("a dropped response is retried with the same key and recovered from the 409", async () => {
    const { client, calls } = scripted([
      "drop",
      {
        status: 409,
        body: { error: { code: "already_exists", details: { identifier: INTENT_KEY } } },
      },
      { status: 200, body: { orders: [{ id: ORDER_ID, metadata: { fes_intent_key: INTENT_KEY } }] } },
      { status: 200, body: wireOrder() },
    ]);
    const placed = await placeZincOrder(client, intent);
    expect(placed.outcome).toBe("recovered");
    expect(placed.order.zincOrderId).toBe(ORDER_ID);
    const keys = calls.slice(0, 2).map((c) => (c.init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toEqual([INTENT_KEY, INTENT_KEY]);
    expect(calls[2].url).toContain(`metadata_value=${INTENT_KEY}`);
    expect(calls[3].url).toEndWith(`/orders/${ORDER_ID}`);
  });

  test("an unconfirmed submission says retry with the same key", async () => {
    const { client } = scripted(["drop", "drop", "drop", { status: 200, body: { orders: [] } }]);
    const error = await placeZincOrder(client, intent).catch((e) => e as ZincError);
    expect(error).toBeInstanceOf(ZincError);
    expect((error as ZincError).code).toBe("submission_unconfirmed");
    expect((error as ZincError).retryable).toBe(true);
  });

  test("synchronous rejections are not retried and do not echo Zinc's wording", async () => {
    const { client, calls } = scripted([
      { status: 400, body: { error: { code: "invalid_shipping_address", message: "101 Market St is bad" } } },
    ]);
    const error = (await placeZincOrder(client, intent).catch((e) => e)) as ZincError;
    expect(error.code).toBe("rejected");
    expect(error.zincCode).toBe("invalid_shipping_address");
    expect(error.message).not.toContain("Market");
    expect(calls).toHaveLength(1);
  });

  test("rejects a bad intent before any request", async () => {
    const { client, calls } = scripted([]);
    const bad = { ...intent, products: [{ url: intent.products[0].url, quantity: 0 }] };
    await expect(placeZincOrder(client, bad)).rejects.toThrow("quantity");
    expect(calls).toHaveLength(0);
  });

  test("snapshots are sanitized and normalized", async () => {
    const { client } = scripted([{ status: 200, body: wireOrder() }]);
    const order = await getZincOrder(client, ORDER_ID);
    expect(order.delivery).toBe("in_transit");
    expect(order.totalCents).toBe(2400);
    expect(order.shipments[0]).toMatchObject({
      carrier: "usps",
      lastEventAt: "2026-12-24T07:18:53.695Z",
      lastEventMessage: "In transit",
    });
    const text = JSON.stringify(order);
    for (const leak of ["4155552671", "someone@example.com", "proof.example", "fes_intent_key", KEY]) {
      expect(text).not.toContain(leak);
    }
  });

  test("an order on a saved retailer login is refused, not relabelled", async () => {
    const { client } = scripted([{ status: 200, body: wireOrder({ retailer_credentials_id: "zn_acct_x" }) }]);
    const error = (await getZincOrder(client, ORDER_ID).catch((e) => e)) as ZincError;
    expect(error.code).toBe("account_mismatch");
  });

  test("failed orders keep only the safe error code", async () => {
    const failed = wireOrder({
      status: "order_failed",
      job_result: { success: false, error: "Out of stock at 101 Market St", error_type: "product_out_of_stock" },
      tracking_numbers: [],
    });
    const { client } = scripted([{ status: 200, body: failed }]);
    const order = await getZincOrder(client, ORDER_ID);
    expect(order).toMatchObject({ status: "failed", terminal: true, delivery: "none" });
    expect(order.failure?.code).toBe("product_out_of_stock");
    expect(JSON.stringify(order)).not.toContain("Market");
  });
});
