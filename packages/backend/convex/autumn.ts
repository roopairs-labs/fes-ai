import { Autumn } from "@useautumn/convex";
import { v, type ObjectType } from "convex/values";

import { components, internal } from "./_generated/api";
import { action as rawAction, type ActionCtx } from "./_generated/server";
import { activeBillingTarget, requireBillingTarget, workspaceBillingArgs, workspaceBillingEnabled } from "./billing/workspace";
import {
  createBillingClient,
  PAID_PRODUCT_IDS,
  PLATINUM_PRODUCT_IDS,
  type BillingCustomer,
} from "./inference/billing";
import { action, appError, enforceAccess } from "./membership/guard";
import { siteUrl } from "./site";

export async function identifyCustomer(ctx: Pick<ActionCtx, "auth" | "runQuery">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  try {
    await enforceAccess(ctx as ActionCtx);
  } catch {
    return null;
  }

  const target = await activeBillingTarget(ctx, identity.subject);
  return target && identifierFor(target);
}

function identifierFor(target: { customerId: string; name: string }) {
  return { customerId: target.customerId, customerData: { name: target.name } };
}

function customerClient(target: { customerId: string; name: string }) {
  return new Autumn(components.autumn, {
    secretKey: process.env.AUTUMN_SECRET_KEY ?? "",
    identify: () => identifierFor(target),
  });
}

const BALANCE_FEATURES = ["messages", "usage", "extra_usage"] as const;
type BalanceFeature = (typeof BALANCE_FEATURES)[number];

function balanceSummary(
  feature: BillingCustomer["features"][string],
  id: BalanceFeature,
  canManage: boolean,
) {
  return {
    balance: feature.balance,
    unlimited: feature.unlimited,
    ...(canManage || id !== "extra_usage" ? {
      included_usage: feature.included_usage,
      interval: feature.interval,
      next_reset_at: feature.next_reset_at,
    } : {}),
    ...(canManage ? { usage: feature.usage } : {}),
  };
}

function customerSummary(customer: BillingCustomer, canManage: boolean) {
  const features: Partial<Record<BalanceFeature, ReturnType<typeof balanceSummary>>> = {};
  for (const id of BALANCE_FEATURES) {
    const feature = customer.features?.[id];
    if (feature) features[id] = balanceSummary(feature, id, canManage);
  }
  const products = customer.products ?? [];
  return {
    products: products.flatMap((product) => {
      if (!canManage && (product.is_add_on || !["active", "trialing", "past_due"].includes(product.status))) {
        return [];
      }
      return [{
        id: product.id, name: product.name,
        status: canManage ? product.status : "active",
        ...(canManage ? {
          is_add_on: product.is_add_on,
          canceled_at: product.canceled_at,
          current_period_end: product.current_period_end,
          trial_ends_at: product.trial_ends_at,
        } : {}),
      }];
    }),
    features,
  };
}

export const createCustomer = action({
  args: workspaceBillingArgs,
  handler: async (ctx, args) => {
    const target = await requireBillingTarget(ctx, args);
    const sdk = createBillingClient();
    if (!sdk) throw appError("BILLING_OFF", "Billing is not available right now.");
    const result = await sdk.customers.create({ id: target.customerId, name: target.name }).catch(() => null);
    const confirmed = await requireBillingTarget(ctx, { expectedWorkspaceId: target.workspaceId });
    if (!result || !result.data || result.error) {
      throw appError("BILLING_UNAVAILABLE", "We couldn’t load your workspace balance. Try again shortly.");
    }
    return { data: customerSummary(result.data, confirmed.canManage), error: null, workspaceId: confirmed.workspaceId };
  },
});

export const billingPortal = action({
  args: workspaceBillingArgs,
  handler: async (ctx, args) => {
    const target = await requireBillingTarget(ctx, { ...args, manage: true });
    const result = await customerClient(target).customers.billingPortal(ctx, {
      returnUrl: new URL("/settings/billing", siteUrl()).href,
    });
    await requireBillingTarget(ctx, { expectedWorkspaceId: target.workspaceId, manage: true });
    return result;
  },
});

export const listProducts = rawAction({
  args: workspaceBillingArgs,
  handler: async (ctx, { expectedWorkspaceId }) => {
    if (!process.env.AUTUMN_SECRET_KEY || !workspaceBillingEnabled()) {
      throw appError("BILLING_OFF", "Billing is not available right now.");
    }
    if (expectedWorkspaceId !== undefined) {
      const target = await requireBillingTarget(ctx, { expectedWorkspaceId });
      const result = await customerClient(target).products.list(ctx);
      await requireBillingTarget(ctx, { expectedWorkspaceId });
      return result;
    }
    const identifier = await identifyCustomer(ctx);
    const catalog = new Autumn(components.autumn, {
      secretKey: process.env.AUTUMN_SECRET_KEY,
      identify: () => identifier,
    });
    const result = await catalog.products.list(ctx);
    if (identifier && (await identifyCustomer(ctx))?.customerId !== identifier.customerId) {
      throw appError("BILLING_WORKSPACE_CHANGED", "Your workspace changed. Reopen billing and try again.");
    }
    return result;
  },
});

const PLANS: ReadonlySet<string> = new Set(["free", ...PAID_PRODUCT_IDS]);
const PLATINUM_PLANS: ReadonlySet<string> = new Set(PLATINUM_PRODUCT_IDS);

const purchaseArgs = {
  ...workspaceBillingArgs,
  productId: v.string(),
  options: v.optional(
    v.array(v.object({ featureId: v.literal("extra_usage"), quantity: v.number() })),
  ),
};

async function assertForSale(
  ctx: Pick<ActionCtx, "runQuery">,
  { productId, options = [] }: ObjectType<typeof purchaseArgs>,
) {
  if (!PLANS.has(productId) || options.length > 0) {
    throw appError("PLAN_UNAVAILABLE", "That plan isn't available. Refresh the page and try again.");
  }
  if (PLATINUM_PLANS.has(productId) && !(await ctx.runQuery(internal.platinum.isOpen, {}))) {
    throw appError("PLATINUM_CLOSED", "Platinum isn't on sale right now.");
  }
}

function checkoutReturnUrl(productId: string) {
  const url = new URL("/settings/billing", siteUrl());
  if (productId !== "free") {
    url.searchParams.set("checkout", productId);
  }
  return url.href;
}

export const checkout = action({
  args: purchaseArgs,
  handler: async (ctx, args) => {
    await assertForSale(ctx, args);
    const target = await requireBillingTarget(ctx, { ...args, manage: true });
    const result = await customerClient(target).checkout(ctx, { productId: args.productId, successUrl: checkoutReturnUrl(args.productId) });
    await requireBillingTarget(ctx, { expectedWorkspaceId: target.workspaceId, manage: true });
    return result;
  },
});

export const attach = action({
  args: purchaseArgs,
  handler: async (ctx, args) => {
    await assertForSale(ctx, args);
    const target = await requireBillingTarget(ctx, { ...args, manage: true });
    const result = await customerClient(target).attach(ctx, { productId: args.productId, successUrl: checkoutReturnUrl(args.productId) });
    await requireBillingTarget(ctx, { expectedWorkspaceId: target.workspaceId, manage: true });
    return result;
  },
});

/** The plan runs to the end of the period already paid for. */
export const cancel = action({
  args: { ...workspaceBillingArgs, productId: v.string() },
  handler: async (ctx, { productId, expectedWorkspaceId }) => {
    const target = await requireBillingTarget(ctx, { expectedWorkspaceId, manage: true });
    const { autumn: sdk } = await customerClient(target).getAuthParams({ ctx });
    const { data, error } = await sdk.cancel({
      customer_id: target.customerId,
      product_id: productId,
    });
    return { data, error: error ? { message: error.message, code: error.code } : null };
  },
});
