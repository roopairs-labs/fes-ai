"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";
import { MotionConfig } from "motion/react";

import { FunnelTracker } from "@/components/analytics/funnel-tracker";
import { ConvexConnection } from "@/components/convex-connection";
import { PostHogIdentity } from "@/components/posthog-identity";
import { useIsDark } from "@/lib/theme";

export function Providers({ children }: { children: React.ReactNode }) {
  const isDark = useIsDark();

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
        <ConvexConnection>
          <PostHogIdentity />
          <FunnelTracker />
          {children}
        </ConvexConnection>
      </ClerkProvider>
    </MotionConfig>
  );
}
