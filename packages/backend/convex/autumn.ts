import { Autumn } from "@useautumn/convex";
import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import { internalQuery, type ActionCtx } from "./_generated/server";
import {
  accessMode,
  enforceAccess,
  mirroredName,
  mirroredPrimaryEmail,
} from "./membership/guard";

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
 * here instead. In invite_only mode a non-member is anonymous to Autumn,
 * which refuses every billing call.
 */
export async function identifyCustomer(ctx: Pick<ActionCtx, "auth" | "runQuery">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  if (accessMode() !== "public") {
    try {
      await enforceAccess(ctx as ActionCtx);
    } catch {
      return null;
    }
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
export const attach = clientApi.attach;
export const checkout = clientApi.checkout;
export const cancel = clientApi.cancel;
export const billingPortal = clientApi.billingPortal;
export const listProducts = clientApi.listProducts;
