"use client";

import { useMemo } from "react";
import { useUser } from "@clerk/nextjs";
import { useConvex, useConvexAuth, type ConvexReactClient } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType, OptionalRestArgs } from "convex/server";
import useSWR, { mutate } from "swr";

import { api } from "@whirl/backend/convex/_generated/api";
import { useBillingState } from "@/lib/deployment-features";

/* Someone's plan and usage, the plans on sale, and buying one. Autumn answers
   all of it through our own functions (convex/autumn.ts), which are called
   here directly. Its React library would do that too, for 73 KB on every page.
   It also asks before sign-in is through, and then waits five seconds before
   it asks again. */

export type BillingError = { message: string; code: string };

const BILLING_OFF: BillingError = { message: "Billing is off.", code: "billing_off" };
const SIGNED_OUT: BillingError = { message: "Nobody is signed in.", code: "signed_out" };
const BILLING_READ_TIMEOUT_MS = 8_000;

/** Whose billing to ask about. Convex has to know them too, or it refuses.
 *  With nobody to ask about, `reason` says why, or is null while that can
 *  still change on its own. */
function useBuyer(): { buyer: string | null; reason: BillingError | null } {
  const billing = useBillingState();
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { user } = useUser();
  if (billing === "off") return { buyer: null, reason: BILLING_OFF };
  if (billing === "unknown" || isLoading) return { buyer: null, reason: null };
  if (!isAuthenticated) return { buyer: null, reason: SIGNED_OUT };
  return { buyer: user?.id ?? null, reason: null };
}

/** Never throws. A call that got lost is an answer with an `error`, and has no
 *  `statusCode`: it may have gone through. */
async function ask<Action extends FunctionReference<"action">>(
  convex: ConvexReactClient,
  action: Action,
  ...args: OptionalRestArgs<Action>
): Promise<FunctionReturnType<Action> | { data: null; error: BillingError; statusCode?: undefined }> {
  try {
    return await convex.action(action, ...args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { data: null, error: { message, code: "convex_action_failed" } };
  }
}

/** What Autumn has on someone. Asked again whenever something that shows it
 *  opens, and when they come back to the tab. */
function useSaved<T>(key: (buyer: string) => string[], load: () => Promise<{ data: T; error: BillingError | null }>) {
  const { buyer, reason } = useBuyer();
  const saved = useSWR<T, BillingError>(buyer && key(buyer), async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { data, error } = await Promise.race([
        load(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject({ message: "Billing did not answer in time.", code: "billing_timeout" } satisfies BillingError),
            BILLING_READ_TIMEOUT_MS,
          );
        }),
      ]);
      if (error) throw error;
      if (data == null) {
        throw { message: "Billing sent an empty answer.", code: "empty_billing_response" } satisfies BillingError;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }, { shouldRetryOnError: false });
  return {
    buyer,
    data: saved.data ?? null,
    isLoading: saved.isLoading || (!buyer && !reason),
    error: reason ?? saved.error ?? null,
    refetch: saved.mutate,
  };
}

const customerKey = (buyer: string) => ["billing/customer", buyer];
const plansKey = (buyer: string) => ["billing/plans", buyer];

/** Someone's plan and usage, and changing the plan. */
export function useCustomer() {
  const convex = useConvex();
  const { buyer, data, isLoading, error, refetch } = useSaved(customerKey, () =>
    ask(convex, api.autumn.createCustomer, {}),
  );

  return useMemo(
    () => ({
      customer: error ? null : data,
      isLoading,
      error,
      refetch,
      checkout: (args: FunctionArgs<typeof api.autumn.checkout>) => ask(convex, api.autumn.checkout, args),
      cancel: (args: FunctionArgs<typeof api.autumn.cancel>) => ask(convex, api.autumn.cancel, args),
      openBillingPortal: (args: FunctionArgs<typeof api.autumn.billingPortal>) =>
        ask(convex, api.autumn.billingPortal, args),
      /** Charges the saved card. When its owner has to confirm that, this
       *  opens the page where they do. */
      attach: async (args: FunctionArgs<typeof api.autumn.attach>) => {
        const answer = await ask(convex, api.autumn.attach, args);
        if (answer.error || !answer.data) return answer;
        if (answer.data.checkout_url) window.location.href = answer.data.checkout_url;
        await Promise.all([refetch(), buyer && mutate(plansKey(buyer))]);
        return answer;
      },
    }),
    [convex, buyer, data, isLoading, error, refetch],
  );
}

/** The plans on sale. Each one's `scenario` says what it is to this person:
 *  their own, an upgrade, a downgrade. */
export function usePricingTable() {
  const convex = useConvex();
  const { data, isLoading, error, refetch } = useSaved(plansKey, () => ask(convex, api.autumn.listProducts, {}));
  return { products: data?.list ?? [], isLoading, error, refetch };
}
