"use client";

import { useMemo, useState } from "react";
import { useConvexAuth, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { useCachedList } from "@/lib/cached-list";
import { useQueryResult } from "@/lib/use-optional-query";
import { shownLimits } from "./plan-usage";
import { usePlanStarts } from "./use-plan-starts";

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
  /* And how many limits each row showed, so it doesn't grow as it lands. */
  const counts = useMemo(
    () =>
      request.data?.map((plan) => ({
        provider: plan.provider,
        lines: plan.status === "connected" && !plan.workspaceOff ? shownLimits(plan.usage) : 0,
      })),
    [request.data],
  );
  const cachedCounts = useCachedList("ai-plan-limits", counts);
  const limits = useMemo(
    () =>
      Object.fromEntries(cachedCounts?.map(({ provider, lines }) => [provider, lines]) ?? []) as Partial<
        Record<AiPlanProvider, number>
      >,
    [cachedCounts],
  );
  const { givenUp, start, giveUp } = usePlanStarts();
  const plans = useMemo(
    () =>
      request.data?.map((plan) =>
        plan.status === "waiting" && givenUp.includes(plan.provider)
          ? { provider: plan.provider, status: "not_connected" as const }
          : plan,
      ),
    [request.data, givenUp],
  );
  const cancel = useMutation(api.aiPlans.signIn.cancel);
  const disconnect = useMutation(api.aiPlans.connections.disconnect);
  const setPaused = useMutation(api.aiPlans.connections.setPaused);

  return {
    plans,
    expected: expected ?? [],
    limits,
    failed,
    retry: () => setFailed(false),
    connect: start,
    giveUp,
    cancel: (provider: AiPlanProvider) => cancel({ provider }),
    disconnect: (provider: AiPlanProvider) => disconnect({ provider }),
    setPaused: (provider: AiPlanProvider, paused: boolean) => setPaused({ provider, paused }),
  };
}
