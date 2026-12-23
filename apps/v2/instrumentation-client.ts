import { initializePostHog } from "@/lib/posthog";
import { startRoutePerformance } from "@/lib/performance";

try {
  initializePostHog();
} catch {
  // Analytics must never prevent the app from hydrating.
}

export function onRouterTransitionStart(
  url: string,
  navigationType: "push" | "replace" | "traverse",
) {
  startRoutePerformance(url, navigationType);
}
