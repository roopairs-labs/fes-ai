"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";
import { api } from "@whirl/backend/convex/_generated/api";
import { AutumnProvider } from "autumn-js/react";
import { ConvexReactClient, useConvex, useConvexAuth, useQueries } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { mutate } from "swr";

import { FunnelTracker } from "@/components/analytics/funnel-tracker";
import { PostHogIdentity } from "@/components/posthog-identity";
import { useAuthForConvex } from "@/lib/convex-auth";
import { useIsDark } from "@/lib/theme";

/* Hoisted: useQueries needs a stable object or it re-subscribes every render. */
const BILLING_FEATURE_QUERY = {
  features: { query: api.features.get, args: {} },
};

function AutumnBridge({ children }: { children: React.ReactNode }) {
  const convex = useConvex();
  const { isAuthenticated } = useConvexAuth();
  const authRef = useRef(isAuthenticated);
  /* Billing off (no AUTUMN_SECRET_KEY on Convex): never call Autumn at all.
     Unlike useDeploymentFeatures, this waits for the live answer instead of
     assuming "on", so a self-hosted deployment never fires a doomed call. */
  const featureResults = useQueries(BILLING_FEATURE_QUERY);
  const features = featureResults.features;
  const billingOn =
    !!features && !(features instanceof Error) && features.billing === true;
  const billingRef = useRef(billingOn);

  /* Autumn's SWR fetches fire the moment the provider mounts — before the
     Convex↔Clerk handshake finishes — so every reload used to hit the
     server unauthenticated and splash identify()'s "No customer
     identifier" error into the console. This facade rejects locally until
     auth is actually attached (Autumn folds the rejection into its quiet
     {data, error} result); the revalidation below refetches the moment
     auth lands. */
  const gatedConvex = useMemo(
    () => ({
      action: (ref: unknown, args: unknown) => {
        if (!billingRef.current) {
          return Promise.reject(new Error("Billing is off, skipping Autumn call"));
        }
        if (!authRef.current) {
          return Promise.reject(new Error("Signed-out, skipping Autumn call"));
        }
        return convex.action(
          ref as Parameters<ConvexReactClient["action"]>[0],
          args as never,
        );
      },
    }),
    [convex],
  );

  /* The gate's view of auth is refreshed on commit, never during render —
     a render React throws away must not be able to open it. Any Autumn
     call that raced ahead of this write is repaired by the revalidation
     right below, which is the same repair the pre-handshake window
     already relies on. */
  useEffect(() => {
    authRef.current = isAuthenticated;
    billingRef.current = billingOn;
    if (!isAuthenticated || !billingOn) return;
    /* Auth just landed — refetch Autumn's data now instead of waiting out
       SWR's error-retry backoff. (Autumn is the only SWR user in this app,
       so revalidating every key is revalidating its keys.) */
    void mutate(() => true);
  }, [isAuthenticated, billingOn]);

  return (
    <AutumnProvider convex={gatedConvex} convexApi={api.autumn}>
      {/* Inside the provider: the funnel's last step watches Autumn's
          customer for the plan that says someone started paying. */}
      <FunnelTracker />
      {children}
    </AutumnProvider>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  const isDark = useIsDark();
  const [convex] = useState(() => {
    const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
    if (!convexUrl) throw new Error("Missing NEXT_PUBLIC_CONVEX_URL");
    return new ConvexReactClient(convexUrl);
  });

  return (
    /* Things fade but don't slide or grow for people who ask their device for
       less motion. */
    <MotionConfig reducedMotion="user">
      <ClerkProvider
        appearance={{
          theme: isDark ? dark : undefined,
          variables: { borderRadius: "0.75rem" },
        }}
      >
        <ConvexProviderWithClerk client={convex} useAuth={useAuthForConvex}>
          <PostHogIdentity />
          <AutumnBridge>{children}</AutumnBridge>
        </ConvexProviderWithClerk>
      </ClerkProvider>
    </MotionConfig>
  );
}
