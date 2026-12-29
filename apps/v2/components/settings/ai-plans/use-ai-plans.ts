"use client";

import { useMemo, useState } from "react";
import { useAction, useConvexAuth, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { planNotice } from "@whirl/backend/convex/aiPlans/notice";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { useCachedList } from "@/lib/cached-list";
import { useQueryResult } from "@/lib/use-optional-query";

/* The signed-in person's AI plans, one for each provider switched on for them.
   The server asks the provider about a waiting sign-in and pushes what it
   hears, so nothing here polls. */
export function useAiPlans() {
  const { isAuthenticated } = useConvexAuth();
  /* A failed request stops asking until `retry`: the answer to a request
     that's still open would be the same failure. */
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.aiPlans.connections.list,
    isAuthenticated && !failed ? {} : "skip",
    "AI plans",
  );
  if (request.failed && !failed) setFailed(true);
  /* Which providers there were last time, so that the card has its place while
     the answer is on its way, instead of pushing the page down when it lands. */
  const providers = useMemo(() => request.data?.map((plan) => plan.provider), [request.data]);
  const expected = useCachedList("ai-plan-providers", providers);
  const connect = useAction(api.aiPlans.signIn.connect);
  const cancel = useMutation(api.aiPlans.signIn.cancel);
  const disconnect = useMutation(api.aiPlans.connections.disconnect);

  return {
    plans: request.data,
    expected: expected ?? [],
    failed,
    retry: () => setFailed(false),
    /** For someone who has just agreed to the notice. */
    connect: (provider: AiPlanProvider) =>
      connect({ provider, wording: planNotice(provider).version }),
    cancel: (provider: AiPlanProvider) => cancel({ provider }),
    disconnect: (provider: AiPlanProvider) => disconnect({ provider }),
  };
}
