"use client";

import { useUser } from "@clerk/nextjs";
import { useEffect, useRef } from "react";

import { withPostHog } from "@/lib/posthog";

export function PostHogIdentity() {
  const { isLoaded, isSignedIn, user } = useUser();
  const identifiedUserId = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoaded) return;

    if (isSignedIn && user) {
      withPostHog((posthog) =>
        posthog.identify(user.id, {
          email: user.primaryEmailAddress?.emailAddress,
          name: user.fullName ?? user.username ?? undefined,
        }),
      );
      identifiedUserId.current = user.id;
      return;
    }

    if (identifiedUserId.current) {
      withPostHog((posthog) => posthog.reset());
      identifiedUserId.current = null;
    }
  }, [isLoaded, isSignedIn, user]);

  return null;
}
