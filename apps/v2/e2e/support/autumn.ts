import { baseURL } from "./server";

type Pool = "usage" | "extra_usage" | "messages";
type Call =
  | "customerReads"
  | "holds"
  | "confirms"
  | "releases"
  | "tracks"
  | "checkouts"
  | "attaches"
  | "cancels"
  | "portals";
type Fixture = {
  plan?: string;
  available: boolean;
  confirmAfter?: number;
  readDelayMs?: number;
  creditsGranted?: number;
  checkoutAvailable?: boolean;
  creditsCheckout?: { amount: number; returnUrl: string };
  balances: Record<Pool, number>;
  calls: Record<Call, number>;
  locks: Map<string, { pool: Pool; amount: number }>;
  confirmations: Set<string>;
};
const customers = new Map<string, Fixture>();

export function setBillingFixture(
  id: string,
  fixture: {
    plan?: string;
    available?: boolean;
    confirmAfter?: number;
    readDelayMs?: number;
    balances?: Partial<Fixture["balances"]>;
    creditsGranted?: number;
    checkoutAvailable?: boolean;
  },
) {
  if (!customers.has(id) && customers.size >= 1_000) {
    const oldest = customers.keys().next().value;
    if (oldest !== undefined) customers.delete(oldest);
  }
  customers.set(id, {
    available: true,
    ...fixture,
    balances: { usage: fixture.plan ? 1 : 0, extra_usage: 0, messages: 15, ...fixture.balances },
    calls: {
      customerReads: 0,
      holds: 0,
      confirms: 0,
      releases: 0,
      tracks: 0,
      checkouts: 0,
      attaches: 0,
      cancels: 0,
      portals: 0,
    },
    locks: new Map(),
    confirmations: new Set(),
  });
}

export function billingFixture(id: string) {
  const fixture = customers.get(id);
  if (!fixture) return null;
  return { ...fixture.calls, ...fixture.balances, activeHolds: fixture.locks.size, creditsCheckout: fixture.creditsCheckout };
}

function productGranted(fixture: Fixture, id: string) {
  return Boolean(fixture.plan && (id === fixture.plan || id === "basic" || id === "can_search"));
}

function poolFor(feature?: string): Pool | undefined {
  if (feature === "ai_cost" || feature === "search" || feature === "usage") return "usage";
  if (feature === "extra_usage" || feature === "messages") return feature;
}

export async function answerAutumn(request: Request) {
  const url = new URL(request.url);
  const body: {
    id?: string;
    customer_id?: string;
    success_url?: string;
    feature_id?: string;
    product_id?: string;
    force_checkout?: boolean;
    options?: { feature_id: string; quantity: number }[];
    required_balance?: number;
    lock?: { lock_id: string };
    lock_id?: string;
    action?: string;
    override_value?: number;
    value?: number;
    idempotency_key?: string;
  } =
    request.method === "POST" ? await request.json() : {};
  const id = body.id ?? body.customer_id ?? url.searchParams.get("customer_id") ??
    url.pathname.match(/^\/v1\/customers\/([^/]+)(?:\/billing_portal)?$/)?.[1] ?? "";
  let fixture = customers.get(id);
  if (!fixture && id && ["/v1/check", "/v1/track"].includes(url.pathname)) {
    setBillingFixture(id, {});
    fixture = customers.get(id);
  }
  if (fixture && request.method === "GET" && /^\/v1\/customers\/[^/]+$/.test(url.pathname)) {
    fixture.calls.customerReads++;
  }
  if (fixture?.available === false) {
    return Response.json({ code: "unavailable", message: "Billing temporarily unavailable" }, { status: 503 });
  }
  if (url.pathname === "/v1/products_beta") {
    return Response.json({
      list: ["free", "mini", "turbo", "mega"].map((plan, index) => ({
        id: plan,
        scenario: plan === (fixture?.plan ?? "free") ? "active" : fixture?.plan ? "upgrade" : "new",
        items: plan === "free" ? [] : [{ type: "price", interval: "month", price: 8.25 + index }],
      })),
    });
  }
  if (fixture && url.pathname.endsWith("/billing_portal")) {
    fixture.calls.portals++;
    return Response.json({ customer_id: id, url: "https://billing.stripe.com/p/session/local-portal-fixture" });
  }
  if (fixture && (url.pathname === "/v1/attach" || url.pathname === "/v1/cancel")) {
    fixture.calls[url.pathname === "/v1/attach" ? "attaches" : "cancels"]++;
    return Response.json({ success: true, customer_id: id });
  }
  if (url.pathname === "/v1/checkout" && body.success_url) {
    if (fixture) fixture.calls.checkouts++;
    const target = new URL(body.success_url);
    if (target.origin !== baseURL) return new Response(null, { status: 400 });
    if (body.product_id === "extra_usage") {
      const option = body.options?.find(({ feature_id }) => feature_id === "extra_usage");
      if (!fixture || !body.force_checkout || !option || fixture.checkoutAvailable === false) {
        return Response.json({ code: "checkout_unavailable" }, { status: 503 });
      }
      fixture.creditsCheckout = { amount: option.quantity, returnUrl: target.href };
      return Response.json({ url: "https://checkout.stripe.com/c/pay/local-credits-fixture" });
    }
    return Response.json({ url: target.href });
  }
  if (url.pathname === "/v1/check" && fixture) {
    const pool = poolFor(body.feature_id);
    const amount = body.required_balance ?? 1;
    const allowed = pool ? fixture.balances[pool] >= amount : productGranted(fixture, body.feature_id ?? body.product_id ?? "");
    if (body.lock) {
      fixture.calls.holds++;
      if (allowed && pool && !fixture.locks.has(body.lock.lock_id)) {
        fixture.balances[pool] -= amount;
        fixture.locks.set(body.lock.lock_id, { pool, amount });
      }
    }
    return Response.json({ allowed });
  }
  if (url.pathname === "/v1/balances.finalize" && fixture && body.lock_id) {
    const confirm = body.action === "confirm";
    fixture.calls[confirm ? "confirms" : "releases"]++;
    const key = request.headers.get("idempotency-key");
    if (key && fixture.confirmations.has(key)) {
      return Response.json({ code: "duplicate_idempotency_key" }, { status: 409 });
    }
    const lock = fixture.locks.get(body.lock_id);
    if (!lock) {
      return Response.json({ code: "invalid_request", message: `Lock not found for ID: ${body.lock_id}` }, { status: 400 });
    }
    fixture.locks.delete(body.lock_id);
    fixture.balances[lock.pool] += lock.amount - (confirm ? body.override_value ?? lock.amount : 0);
    if (key) fixture.confirmations.add(key);
    return Response.json({ success: true });
  }
  if (url.pathname === "/v1/track" && fixture && body.idempotency_key) {
    fixture.calls.tracks++;
    const pool = poolFor(body.feature_id);
    if (!pool) return Response.json({ code: "feature_not_found" }, { status: 404 });
    if (fixture.confirmations.has(body.idempotency_key)) {
      return Response.json({ code: "duplicate_idempotency_key" }, { status: 409 });
    }
    fixture.confirmations.add(body.idempotency_key);
    fixture.balances[pool] -= body.value ?? 0;
    return Response.json({ code: "event_received" });
  }
  if (/^\/v1\/customers(?:\/[^/]+)?$/.test(url.pathname)) {
    if (fixture?.readDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(fixture.readDelayMs!, 5_000)));
    }
    let plan = fixture?.plan;
    if (fixture?.confirmAfter && fixture.confirmAfter > 0) {
      fixture.confirmAfter--;
      plan = undefined;
    }
    return Response.json({
      id,
      products: [{ id: plan ?? "free", name: plan === "mini" ? "Mini" : "Free", status: "active" }],
      features: {
        messages: { balance: fixture?.balances.messages ?? 15, included_usage: 15 },
        ...(plan ? { basic: {}, usage: { balance: fixture?.balances.usage ?? 1, included_usage: 1 } } : {}),
        ...(fixture ? { extra_usage: {
          balance: fixture.balances.extra_usage,
          included_usage: fixture.creditsGranted,
        } } : {}),
      },
    });
  }
  return Response.json({ code: "fixture_not_configured" }, { status: 404 });
}
