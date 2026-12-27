import type { ConvexReactClient } from "convex/react";

/** Resolves once our server has answered everything asked through this client. */
export function answered(client: ConvexReactClient): Promise<void> {
  return new Promise((resolve) => {
    const check = ({ hasInflightRequests }: { hasInflightRequests: boolean }) => {
      if (hasInflightRequests) return;
      stopWatching();
      resolve();
    };
    const stopWatching = client.subscribeToConnectionState(check);
    check(client.connectionState());
  });
}
