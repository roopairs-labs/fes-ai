import { expect, test } from "bun:test";

import {
  createZincSandboxClient,
  getZincOrder,
  newZincIdempotencyKey,
  placeZincOrder,
} from "../convex/procurement/zincSandbox";
import type { ZincOrderIntent } from "../convex/procurement/zincTypes";

/* Real Zinc test mode, opt-in: ZINC_SANDBOX_E2E=1 bun test tests/zincSandbox.test.ts
   Mints one free sandbox key per run (POST /sandbox/keys, no account, no
   email; Zinc allows 5 a day per IP) that lives only in this process, or
   reuses ZINC_SANDBOX_KEY if it holds a zn_test_ key. It orders Zinc's own test product to Zinc's own
   sample address, and never touches a live key, wallet or retailer. */

const enabled = process.env.ZINC_SANDBOX_E2E === "1";

let sandboxKey: Promise<string> | undefined;
const getSandboxKey = () => (sandboxKey ??= mintSandboxKey());

async function mintSandboxKey(): Promise<string> {
  const reused = process.env.ZINC_SANDBOX_KEY;
  if (reused?.startsWith("zn_test_")) return reused;
  const response = await fetch("https://api.zinc.com/sandbox/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const { api_key: key } = (await response.json()) as { api_key?: string };
  if (!key?.startsWith("zn_test_")) {
    throw new Error(`Zinc didn't mint a test key (HTTP ${response.status})`);
  }
  return key;
}

const intent = (): ZincOrderIntent => ({
  idempotencyKey: newZincIdempotencyKey(),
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
});

test.skipIf(!enabled)(
  "sandbox: a lost create response is recovered with the same key, then tracked to delivery",
  async () => {
    const apiKey = await getSandboxKey();
    let dropped = false;
    /* The first POST really reaches Zinc; its response is thrown away to
       mimic a timeout after Zinc created the order. */
    const lossyFetch = (async (url: string, init?: RequestInit) => {
      const response = await fetch(url, init);
      if (!dropped && init?.method === "POST") {
        dropped = true;
        throw new TypeError("response lost");
      }
      return response;
    }) as unknown as typeof fetch;
    const client = createZincSandboxClient({ apiKey, fetch: lossyFetch, sleep: async () => {} });

    const first = intent();
    const placed = await placeZincOrder(client, first);
    expect(dropped).toBe(true);
    expect(placed).toMatchObject({ mode: "test", placedOn: "zinc_sandbox_account", outcome: "recovered" });

    const again = await placeZincOrder(client, first);
    expect(again.outcome).toBe("recovered");
    expect(again.order.zincOrderId).toBe(placed.order.zincOrderId);

    let order = placed.order;
    for (let i = 0; i < 20 && order.delivery !== "delivered"; i++) {
      await Bun.sleep(1000);
      order = await getZincOrder(client, placed.order.zincOrderId);
    }
    expect(order).toMatchObject({ status: "placed", terminal: true, delivery: "delivered" });
    expect(order.shipments.length).toBeGreaterThan(0);
    expect(JSON.stringify(order)).not.toContain("4155552671");
  },
  60_000,
);

test.skipIf(!enabled)(
  "sandbox: synchronous and asynchronous failures map to typed results",
  async () => {
    const client = createZincSandboxClient({ apiKey: await getSandboxKey() });
    const badAddress = intent();
    badAddress.products[0].url = "https://zinc.com/shop/products/test-invalid-address";
    await expect(placeZincOrder(client, badAddress)).rejects.toMatchObject({
      code: "rejected",
      zincCode: "invalid_shipping_address",
    });

    const outOfStock = intent();
    outOfStock.products[0].url = "https://zinc.com/shop/products/test-out-of-stock";
    let order = (await placeZincOrder(client, outOfStock)).order;
    for (let i = 0; i < 30 && !order.terminal; i++) {
      await Bun.sleep(1000);
      order = await getZincOrder(client, order.zincOrderId);
    }
    expect(order.status).toBe("failed");
    /* Docs say product_out_of_stock; the sandbox sends out_of_stock. */
    expect(["out_of_stock", "product_out_of_stock"]).toContain(order.failure?.code ?? "");
  },
  60_000,
);
