"use client";

import { api } from "@whirl/backend/convex/_generated/api";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

import { useModelAccess } from "@/lib/model-access";
import { defaultModelFor, type DefaultModel } from "@/lib/models";
import { useClock } from "@/lib/use-clock";
import { useMemberQuery } from "@/lib/use-member-query";
import { resetTime } from "../settings/ai-plans/plan-words";

/* What a reply that failed on the person's own plan or key adds to its banner. */

/** The one way such a reply moves off their plan or key: they press this. */
export function UseFesAiButton({
  onUse,
  className,
}: {
  onUse: (model: DefaultModel) => void;
  className: string;
}) {
  const { isPaid } = useModelAccess();
  return (
    <button type="button" onClick={() => onUse(defaultModelFor(isPaid))} className={className}>
      Use FES AI for this chat
    </button>
  );
}

/** When the plan's limit ends, if the connection knows. */
export function PlanLimitEnds({ provider }: { provider: AiPlanProvider }) {
  const plans = useMemberQuery(api.aiPlans.connections.list, {}, "plan limit");
  const plan = plans?.find((entry) => entry.provider === provider);
  const until = (plan?.status === "connected" && plan.limitedUntil) || 0;
  const label = useClock((now) => (until > now ? resetTime(until, now) : null));
  return label ? ` The limit lasts until ${label}.` : null;
}
