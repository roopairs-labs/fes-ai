import { v } from "convex/values";

import {
  createBillingClient,
  EXTRA_USAGE_FEATURE_ID,
  EXTRA_USAGE_PRODUCT_ID,
  snapshotPlanState,
  USAGE_FEATURE_ID,
} from "../inference/billing";
import { readJsonCapped } from "../inference/urlSafety";
import { action, appError } from "../membership/guard";
import { siteUrl } from "../site";
import { requireBillingTarget, workspaceBillingArgs } from "./workspace";

function hostedCheckoutUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === "https:" && url.hostname === "checkout.stripe.com" && !url.port) return url.href;
    return null;
  } catch {
    return null;
  }
}

export const start = action({
  args: { ...workspaceBillingArgs, amount: v.number() },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, { amount, expectedWorkspaceId }) => {
    if (!Number.isSafeInteger(amount) || amount < 5 || amount > 500) {
      throw appError("CREDITS_AMOUNT", "Choose an amount from $5 to $500 in whole dollars.");
    }
    const key = process.env.AUTUMN_SECRET_KEY;
    const autumn = createBillingClient();
    if (!key || !autumn) throw appError("BILLING_OFF", "Credits are not available right now.");
    const { customerId, workspaceId } = await requireBillingTarget(ctx, { expectedWorkspaceId, manage: true });
    const customer = await autumn.customers.get(customerId).catch(() => null);
    if (customer?.statusCode !== 200 || customer.error || !customer.data) {
      throw appError("CREDITS_BALANCE_UNAVAILABLE", "We couldn’t check your workspace plan. Try again shortly.");
    }
    if (!snapshotPlanState(customer.data).isPaid || customer.data.features?.[USAGE_FEATURE_ID]?.unlimited) {
      throw appError("CREDITS_NOT_AVAILABLE", "Only paid plans with a usage limit can buy credits.");
    }
    await requireBillingTarget(ctx, { expectedWorkspaceId: workspaceId, manage: true });
    const returnUrl = new URL("/settings/extra-usage?checkout=credits", siteUrl());
    const response = await fetch("https://api.useautumn.com/v1/checkout", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "x-api-version": "1.2",
      },
      body: JSON.stringify({
        customer_id: customerId,
        product_id: EXTRA_USAGE_PRODUCT_ID,
        options: [{ feature_id: EXTRA_USAGE_FEATURE_ID, quantity: amount }],
        success_url: returnUrl.href,
        force_checkout: true,
      }),
      signal: AbortSignal.timeout(4_000),
    }).catch(() => null);
    const payload = response?.status === 200 ? await readJsonCapped(response).catch(() => null) : null;
    const url = hostedCheckoutUrl(payload && typeof payload === "object" && "url" in payload ? payload.url : null);
    if (!url) throw appError("CREDITS_CHECKOUT_UNAVAILABLE", "We couldn’t open secure checkout. No payment was taken here.");
    await requireBillingTarget(ctx, { expectedWorkspaceId: workspaceId, manage: true });
    return { url };
  },
});
