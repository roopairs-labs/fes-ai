"use client";

import { useMemo, useState } from "react";
import { useConvexAuth, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { ConnectionProvider } from "@whirl/backend/convex/aiPlans/tables";
import { useCachedList } from "@/lib/cached-list";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { useQueryResult } from "@/lib/use-optional-query";

/* The person's connected plans and saved keys, in the order they arranged. A
   move shows at once, and goes back if the server refuses it. */
export function useConnectionOrder() {
  const { isAuthenticated } = useConvexAuth();
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.aiPlans.order.list,
    isAuthenticated && !failed ? {} : "skip",
    "order of your plans and keys",
  );
  if (request.failed && !failed) setFailed(true);
  /* So the card has its place while the answer is on its way. */
  const connections = useCachedList("connection-order", request.data);
  const save = useMutation(api.aiPlans.order.save).withOptimisticUpdate((store, { order }) => {
    const list = store.getQuery(api.aiPlans.order.list, {});
    if (!list) return;
    store.setQuery(
      api.aiPlans.order.list,
      {},
      order.flatMap((provider) => list.find((entry) => entry.provider === provider) ?? []),
    );
  });
  const order = useMemo(() => connections?.map((entry) => entry.provider) ?? [], [connections]);

  return {
    connections: connections ?? [],
    order,
    loaded: request.data !== undefined,
    failed,
    retry: () => setFailed(false),
    save: (next: ConnectionProvider[]) => {
      save({ order: next }).catch((cause: unknown) => {
        showToast(errorText(cause, "Couldn't save the order. Try again?"));
      });
    },
  };
}
