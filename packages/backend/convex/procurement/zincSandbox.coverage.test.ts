import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createZincSandboxClient,
  findZincOrderByIntent,
  getZincOrder,
  newZincIdempotencyKey,
  placeZincOrder,
} from "./zincSandbox";
import type { ZincError, ZincOrderIntent } from "./zincTypes";

const API_KEY = "zn_test_unit_fixture";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";
const INTENT_KEY = "unit-intent-0001";
const PRODUCT_URL = "https://zinc.com/shop/products/test-success";

const intent: ZincOrderIntent = {
  idempotencyKey: INTENT_KEY,
  account: { kind: "zinc_sandbox" },
  products: [{ url: PRODUCT_URL, quantity: 1 }],
  shippingAddress: {
    firstName: "Sandbox",
    lastName: "Agent",
    addressLine1: "101 Test St",
    city: "Springfield",
    state: "CA",
    postalCode: "94105",
    phoneNumber: "4155550100",
    country: "US",
  },
  maxPriceCents: 2500,
};

const shipTo = (change: Partial<ZincOrderIntent["shippingAddress"]>) => ({
  shippingAddress: { ...intent.shippingAddress, ...change },
});
const product = (change: Partial<ZincOrderIntent["products"][number]>) => ({
  products: [{ ...intent.products[0], ...change }],
});

const order = {
  id: ORDER_ID,
  status: "pending",
  items: [{ id: "item-1", url: PRODUCT_URL, quantity: 1, status: "pending" }],
  created_at: "2026-12-24T07:18:46",
  updated_at: "2026-12-24T07:18:46",
};
const listed = (id: string, key = INTENT_KEY) => ({ id, metadata: { fes_intent_key: key } });

/** A client that tries once per call and gets these replies in turn. */
function zincReplying(...replies: [status: number, body: unknown][]) {
  const requests: { url: URL; init: RequestInit }[] = [];
  const answer = async (url: string, init: RequestInit) => {
    requests.push({ url: new URL(url), init });
    const reply = replies.shift();
    if (!reply) throw new Error("Zinc was asked more often than the test expected");
    const [status, body] = reply;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  const client = createZincSandboxClient({
    apiKey: API_KEY,
    maxAttempts: 1,
    fetch: answer as unknown as typeof fetch,
  });
  return { client, requests };
}

/** What a failed call tells its caller, or null when it worked. */
async function failure(call: Promise<unknown>) {
  const error = await call.then(
    () => null,
    (reason: unknown) => reason as ZincError,
  );
  return error && { code: error.code, retryable: error.retryable, zincCode: error.zincCode };
}

afterEach(() => vi.useRealTimers());

describe("one reply from Zinc", () => {
  test.each([
    [401, { error: { code: "invalid_api_key" } }, "unauthorized", false, "invalid_api_key"],
    [403, "", "unauthorized", false, undefined],
    [402, {}, "insufficient_funds", false, undefined],
    [400, { code: "insufficient_funds" }, "insufficient_funds", false, "insufficient_funds"],
    [404, {}, "not_found", false, undefined],
    [422, { error: { code: "validation_error" } }, "invalid_intent", false, "validation_error"],
    [418, { error: { code: "Card 0000 declined" } }, "rejected", false, undefined],
    [429, {}, "rate_limited", true, undefined],
    [500, {}, "server", true, undefined],
    [502, "<html>Bad gateway</html>", "server", true, undefined],
  ])("%i with %j reads as %s", async (status, body, code, retryable, zincCode) => {
    const { client, requests } = zincReplying([status, body]);
    expect(await failure(getZincOrder(client, ORDER_ID))).toEqual({ code, retryable, zincCode });
    expect(requests).toHaveLength(1);
  });

  test.each([["not json"], [{ id: ORDER_ID, status: "pending" }]])(
    "an order that reads %j is a bad response",
    async (body) => {
      const { client } = zincReplying([200, body]);
      expect(await failure(getZincOrder(client, ORDER_ID))).toMatchObject({ code: "bad_response", retryable: false });
    },
  );

  test.each([
    ["the 15 second default", undefined, 15_000],
    ["the limit it was given", 5_000, 5_000],
  ])("that never comes is a timeout after %s", async (_label, timeoutMs, limit) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const client = createZincSandboxClient({
      apiKey: API_KEY,
      maxAttempts: 1,
      timeoutMs,
      fetch: ((_url: string, init: RequestInit) => {
        signal = init.signal!;
        return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      }) as unknown as typeof fetch,
    });
    const outcome = failure(getZincOrder(client, ORDER_ID));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ code: "timeout", retryable: true });
  });

  test("stops the clock on its time limit", async () => {
    vi.useFakeTimers();
    const { client } = zincReplying([200, order]);
    await getZincOrder(client, ORDER_ID);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a dropped connection is unreachable, not a timeout", async () => {
    const client = createZincSandboxClient({
      apiKey: API_KEY,
      maxAttempts: 1,
      fetch: async () => Promise.reject(new TypeError("connection reset")),
    });
    expect(await failure(getZincOrder(client, ORDER_ID))).toMatchObject({ code: "unreachable", retryable: true });
  });
});

describe("the API key", () => {
  test("still works when pasted with stray spaces", async () => {
    let authorization: string | null = null;
    const client = createZincSandboxClient({
      apiKey: `  ${API_KEY}\n`,
      fetch: async (_url, init) => {
        authorization = new Headers(init?.headers).get("Authorization");
        return Response.json(order);
      },
    });
    await getZincOrder(client, ORDER_ID);
    expect(authorization).toBe(`Bearer ${API_KEY}`);
  });

  test.each([
    [" zn_live_fixture", "live_mode_unsupported"],
    ["", "invalid_key"],
    ["zn_test_", "invalid_key"],
    ["zn_test_two words", "invalid_key"],
  ])("%j is refused as %s", (apiKey, code) => {
    expect(() => createZincSandboxClient({ apiKey })).toThrow(expect.objectContaining({ code }));
  });
});

describe("looking up an order", () => {
  test.each(["", "order-1", `${ORDER_ID}/cancel`, "../wallet"])("by the id %j is refused unsent", async (id) => {
    const { client, requests } = zincReplying();
    expect(await failure(getZincOrder(client, id))).toMatchObject({ code: "invalid_intent" });
    expect(requests).toHaveLength(0);
  });

  test("by its key asks for that key, then reads the match by id", async () => {
    const { client, requests } = zincReplying(
      [200, { orders: [listed("another-order", "another-key"), listed(ORDER_ID)] }],
      [200, order],
    );
    expect(await findZincOrderByIntent(client, INTENT_KEY)).toMatchObject({ zincOrderId: ORDER_ID, status: "queued" });
    expect(Object.fromEntries(requests[0].url.searchParams)).toEqual({
      metadata_key: "fes_intent_key",
      metadata_value: INTENT_KEY,
      limit: "2",
    });
    expect(requests[1].url.pathname).toBe(`/orders/${ORDER_ID}`);
  });

  test("by its key finds nothing when no order carries that key", async () => {
    const { client } = zincReplying([200, { orders: [listed("another-order", "another-key"), { id: "untagged" }] }]);
    expect(await findZincOrderByIntent(client, INTENT_KEY)).toBeNull();
  });

  test.each([
    ["two orders share it", 200, { orders: [listed(ORDER_ID), listed("another-order")] }, "bad_response"],
    ["the list is unreadable", 200, { orders: "none" }, "bad_response"],
    ["the test key is refused", 401, {}, "unauthorized"],
  ])("by its key fails when %s", async (_label, status, body, code) => {
    const { client, requests } = zincReplying([status, body]);
    expect(await failure(findZincOrderByIntent(client, INTENT_KEY))).toMatchObject({ code });
    expect(requests).toHaveLength(1);
  });
});

describe("placing an order", () => {
  test("sends every detail it was given", async () => {
    const { client, requests } = zincReplying([201, { ...order, items: [{ ...order.items[0], quantity: 100 }] }]);
    const variant = [{ label: "Color", value: "Red" }];
    await placeZincOrder(client, {
      ...intent,
      ...product({ quantity: 100, variant }),
      ...shipTo({ addressLine2: "Suite 5", country: "us" }),
      poNumber: "PO-77",
    });
    expect(new Headers(requests[0].init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      products: [{ url: PRODUCT_URL, quantity: 100, variant }],
      shipping_address: {
        first_name: "Sandbox",
        last_name: "Agent",
        address_line1: "101 Test St",
        address_line2: "Suite 5",
        city: "Springfield",
        state: "CA",
        postal_code: "94105",
        phone_number: "4155550100",
        country: "US",
      },
      max_price: 2500,
      idempotency_key: INTENT_KEY,
      metadata: { fes_intent_key: INTENT_KEY },
      po_number: "PO-77",
    });
  });

  test("leaves out details it wasn't given", async () => {
    const { client, requests } = zincReplying([201, order]);
    await placeZincOrder(client, { ...intent, ...product({ variant: [] }), ...shipTo({ state: undefined }) });
    const body = JSON.parse(String(requests[0].init.body));
    expect(body).not.toHaveProperty("po_number");
    expect(body.products).toEqual([{ url: PRODUCT_URL, quantity: 1 }]);
    expect(body.shipping_address).not.toHaveProperty("state");
    expect(body.shipping_address).not.toHaveProperty("address_line2");
  });

  test.each<[string, Partial<ZincOrderIntent>]>([
    ["zinc_sandbox", { account: { kind: "company_login" } as never }],
    ["idempotencyKey", { idempotencyKey: "" }],
    ["idempotencyKey", { idempotencyKey: "k".repeat(37) }],
    ["idempotencyKey", { idempotencyKey: "two words" }],
    ["maxPriceCents", { maxPriceCents: -1 }],
    ["maxPriceCents", { maxPriceCents: 25.5 }],
    ["products", { products: [] }],
    ["product url", product({ url: "http://zinc.com/shop/products/test-success" })],
    ["quantity", product({ quantity: 101 })],
    ["quantity", product({ quantity: 1.5 })],
    ["quantity", { products: [...intent.products, { url: PRODUCT_URL, quantity: 0 }] }],
    ["firstName", shipTo({ firstName: " " })],
    ["lastName", shipTo({ lastName: " " })],
    ["addressLine1", shipTo({ addressLine1: " " })],
    ["city", shipTo({ city: " " })],
    ["postalCode", shipTo({ postalCode: " ", country: "CA" })],
    ["phoneNumber", shipTo({ phoneNumber: " " })],
    ["60 characters", shipTo({ addressLine1: "a".repeat(61) })],
    ["60 characters", shipTo({ addressLine2: "a".repeat(61) })],
    ["country", shipTo({ country: "USA" })],
    ["postalCode", shipTo({ postalCode: "9410" })],
    ["postalCode", shipTo({ postalCode: "94105-12", country: "us" })],
  ])("names %s as the problem and sends nothing: %j", async (problem, change) => {
    const { client, requests } = zincReplying();
    await expect(placeZincOrder(client, { ...intent, ...change })).rejects.toMatchObject({
      code: "invalid_intent",
      message: expect.stringContaining(problem),
    });
    expect(requests).toHaveLength(0);
  });

  test.each<[string, Partial<ZincOrderIntent>]>([
    ["a key and address at their limits", {
      idempotencyKey: "k".repeat(36),
      ...shipTo({ addressLine1: "a".repeat(60), addressLine2: "b".repeat(60) }),
    }],
    ["a zero price limit", { maxPriceCents: 0 }],
    ["a ZIP with its extension", shipTo({ postalCode: "94105-1234" })],
    ["a postal code from another country", shipTo({ postalCode: "K1A 0B1", country: "CA" })],
  ])("accepts %s", async (_label, change) => {
    const { client } = zincReplying([201, order]);
    expect(await placeZincOrder(client, { ...intent, ...change })).toMatchObject({ outcome: "created" });
  });

  test("takes a new key made for it, and no two keys match", async () => {
    const [first, second] = [newZincIdempotencyKey(), newZincIdempotencyKey()];
    expect(first).not.toBe(second);
    const { client, requests } = zincReplying([200, order]);
    await placeZincOrder(client, { ...intent, idempotencyKey: first });
    expect(new Headers(requests[0].init.headers).get("Idempotency-Key")).toBe(first);
  });

  test.each([429, 500, 503])(
    "a %i may still have placed it, so the order is looked up before anything is reported",
    async (status) => {
      const { client, requests } = zincReplying([status, {}], [200, { orders: [listed(ORDER_ID)] }], [200, order]);
      expect(await placeZincOrder(client, intent)).toMatchObject({
        outcome: "recovered",
        order: { zincOrderId: ORDER_ID },
      });
      expect(requests.map(({ init }) => init.method)).toEqual(["POST", "GET", "GET"]);
    },
  );

  test("a used key whose order can't be read yet is unconfirmed, so the caller tries it again", async () => {
    const { client } = zincReplying([409, { error: { code: "already_exists" } }], [503, {}]);
    expect(await failure(placeZincOrder(client, intent))).toMatchObject({
      code: "submission_unconfirmed",
      retryable: true,
    });
  });

  test("any other conflict is a refusal, with no search for an earlier order", async () => {
    const { client, requests } = zincReplying([409, { error: { code: "order_locked" } }]);
    expect(await failure(placeZincOrder(client, intent))).toMatchObject({ code: "rejected", zincCode: "order_locked" });
    expect(requests).toHaveLength(1);
  });

  test("a fault of our own is passed on, not taken for a lost reply", async () => {
    const fault = new Error("not from Zinc");
    const send = vi.fn(async () => Promise.reject(fault));
    await expect(placeZincOrder({ send }, intent)).rejects.toBe(fault);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
