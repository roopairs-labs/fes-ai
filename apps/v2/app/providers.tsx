"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { dark } from "@clerk/themes";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { MotionConfig } from "motion/react";
import { useState } from "react";

import { FunnelTracker } from "@/components/analytics/funnel-tracker";
import { PostHogIdentity } from "@/components/posthog-identity";
import { useAuthForConvex } from "@/lib/convex-auth";
import { useIsDark } from "@/lib/theme";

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
          <FunnelTracker />
          {children}
        </ConvexProviderWithClerk>
      </ClerkProvider>
    </MotionConfig>
  );
}
