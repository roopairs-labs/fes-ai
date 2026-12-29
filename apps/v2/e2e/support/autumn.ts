import { baseURL } from "./server";

const customers = new Map<string, { plan?: string; available: boolean; confirmAfter?: number }>();

export function setBillingFixture(
  id: string,
  fixture: { plan?: string; available?: boolean; confirmAfter?: number },
) {
  if (!customers.has(id) && customers.size >= 1_000) {
    const oldest = customers.keys().next().value;
    if (oldest !== undefined) customers.delete(oldest);
  }
  customers.set(id, { available: true, ...fixture });
}

export async function answerAutumn(request: Request) {
  const url = new URL(request.url);
  const body: { id?: string; customer_id?: string; success_url?: string } =
    request.method === "POST" ? await request.json() : {};
  const id = body.id ?? body.customer_id ?? url.searchParams.get("customer_id") ??
    url.pathname.match(/^\/v1\/customers\/([^/]+)$/)?.[1] ?? "";
  const fixture = customers.get(id);
  if (fixture?.available === false) {
    return Response.json({ code: "unavailable", message: "Billing temporarily unavailable" }, { status: 503 });
  }
  if (url.pathname === "/v1/products_beta") {
    return Response.json({
      list: ["free", "mini", "turbo", "mega"].map((plan) => ({
        id: plan,
        scenario: plan === (fixture?.plan ?? "free") ? "active" : fixture?.plan ? "upgrade" : "new",
      })),
    });
  }
  if (url.pathname === "/v1/checkout" && body.success_url) {
    const target = new URL(body.success_url);
    if (target.origin !== baseURL) return new Response(null, { status: 400 });
    return Response.json({ url: target.href });
  }
  if (/^\/v1\/customers(?:\/[^/]+)?$/.test(url.pathname)) {
    let plan = fixture?.plan;
    if (fixture?.confirmAfter && fixture.confirmAfter > 0) {
      fixture.confirmAfter--;
      plan = undefined;
    }
    return Response.json({
      id,
      products: [{ id: plan ?? "free", name: plan === "mini" ? "Mini" : "Free", status: "active" }],
      features: {
        messages: { balance: 15, included_usage: 15 },
        ...(plan ? { basic: {}, usage: { balance: 1, included_usage: 1 } } : {}),
      },
    });
  }
  return Response.json({ code: "fixture_not_configured" }, { status: 404 });
}
