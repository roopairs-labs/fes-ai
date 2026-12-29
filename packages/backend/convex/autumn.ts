import { Autumn } from "@useautumn/convex";
import { v, type ObjectType } from "convex/values";

import { components, internal } from "./_generated/api";
import { internalQuery, type ActionCtx } from "./_generated/server";
import { PAID_PRODUCT_IDS, PLATINUM_PRODUCT_IDS } from "./inference/billing";
import {
  action,
  appError,
  enforceAccess,
  mirroredName,
  mirroredPrimaryEmail,
} from "./membership/guard";
import { siteUrl } from "./site";

/**
 * The billing contact for a subject, from the Svix-verified Clerk webhook
 * mirror. Clerk's plain Convex session token has no email or name claims,
 * and a JWT template's email is unverified unless checked, so the token is
 * never asked. The address is the verified primary email only (the same
 * source confirmedEmailFor uses), so a receipt or checkout link never goes
 * to an address the person hasn't proven.
 */
export const customerProfile = internalQuery({
  args: { subject: v.string() },
  returns: v.object({
    email: v.union(v.string(), v.null()),
    name: v.optional(v.string()),
  }),
  handler: async (ctx, { subject }) => {
    const [email, name] = await Promise.all([
      mirroredPrimaryEmail(ctx, subject),
      mirroredName(ctx, subject),
    ]);
    return { email, ...(name ? { name } : {}) };
  },
});

/**
 * Who Autumn bills. The client billing actions below come from the Autumn
 * library, so they can't use the guarded builders; the membership gate runs
 * here instead. Someone it turns away is anonymous to Autumn, which refuses
 * every billing call.
 */
export async function identifyCustomer(ctx: Pick<ActionCtx, "auth" | "runQuery">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  try {
    await enforceAccess(ctx as ActionCtx);
  } catch {
    return null;
  }

  const profile = await ctx.runQuery(internal.autumn.customerProfile, {
    subject: identity.subject,
  });
  // Keep the existing Autumn customer key. Changing this to tokenIdentifier
  // would create a second billing customer for every current user.
  return {
    customerId: identity.subject,
    customerData: {
      email: profile.email ?? undefined,
      name: profile.name,
    },
  };
}

export const autumn = new Autumn(components.autumn, {
  secretKey: process.env.AUTUMN_SECRET_KEY ?? "",
  identify: identifyCustomer,
});

// The React app only uses these operations. Keeping track/check/usage and the
// entity/referral/event APIs unexported both shrinks the Convex function list
// and prevents browsers from writing usage directly. Server-side metering stays
// on the direct Autumn SDK path used by the inference workers.
const clientApi = autumn.api();

export const createCustomer = clientApi.createCustomer;
export const billingPortal = clientApi.billingPortal;
export const listProducts = clientApi.listProducts;

const EXTRA_USAGE = "extra_usage";
/** Whole dollars. The same bounds as apps/v2/lib/extra-usage.ts. */
const MIN_TOPUP_USD = 5;
const MAX_TOPUP_USD = 500;

const PLANS: ReadonlySet<string> = new Set(["free", ...PAID_PRODUCT_IDS]);
const PLATINUM_PLANS: ReadonlySet<string> = new Set(PLATINUM_PRODUCT_IDS);

/* The browser picks a product and, for extra usage, an amount. Prices,
   trials, rewards and checkout settings live in the Autumn configuration, so
   these three are written out here instead of re-exported: the library's own
   versions take all of that as arguments. */
const purchaseArgs = {
  productId: v.string(),
  options: v.optional(
    v.array(v.object({ featureId: v.literal(EXTRA_USAGE), quantity: v.number() })),
  ),
};

async function assertForSale(
  ctx: Pick<ActionCtx, "runQuery">,
  { productId, options = [] }: ObjectType<typeof purchaseArgs>,
) {
  if (productId === EXTRA_USAGE) {
    const dollars = options.length === 1 ? options[0]!.quantity : NaN;
    if (!Number.isInteger(dollars) || dollars < MIN_TOPUP_USD || dollars > MAX_TOPUP_USD) {
      throw appError(
        "TOPUP_AMOUNT",
        `Choose a whole amount from $${MIN_TOPUP_USD} to $${MAX_TOPUP_USD}.`,
      );
    }
    return;
  }
  if (!PLANS.has(productId) || options.length > 0) {
    throw appError("PLAN_UNAVAILABLE", "That plan isn't available. Refresh the page and try again.");
  }
  if (PLATINUM_PLANS.has(productId) && !(await ctx.runQuery(internal.platinum.isOpen, {}))) {
    throw appError("PLATINUM_CLOSED", "Platinum isn't on sale right now.");
  }
}

function checkoutReturnUrl(productId: string) {
  const path = productId === EXTRA_USAGE ? "/settings/extra-usage" : "/settings/billing";
  const url = new URL(path, siteUrl());
  if (productId !== "free" && productId !== EXTRA_USAGE) {
    url.searchParams.set("checkout", productId);
  }
  return url.href;
}

export const checkout = action({
  args: purchaseArgs,
  handler: async (ctx, args) => {
    await assertForSale(ctx, args);
    return await autumn.checkout(ctx, { ...args, successUrl: checkoutReturnUrl(args.productId) });
  },
});

export const attach = action({
  args: purchaseArgs,
  handler: async (ctx, args) => {
    await assertForSale(ctx, args);
    return await autumn.attach(ctx, { ...args, successUrl: checkoutReturnUrl(args.productId) });
  },
});

/** The plan runs to the end of the period already paid for. */
export const cancel = action({
  args: { productId: v.string() },
  handler: async (ctx, { productId }) => {
    const { autumn: sdk, identifierOpts } = await autumn.getAuthParams({ ctx });
    const { data, error } = await sdk.cancel({
      customer_id: identifierOpts.customerId,
      product_id: productId,
    });
    return { data, error: error ? { message: error.message, code: error.code } : null };
  },
});
