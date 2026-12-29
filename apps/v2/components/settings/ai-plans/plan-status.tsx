import {
  IconAlertTriangleFilled,
  IconCircleCheckFilled,
  IconClockFilled,
  IconLockFilled,
  IconPlayerPauseFilled,
  type Icon,
} from "@tabler/icons-react";
import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planName } from "@whirl/backend/convex/aiPlans/providers";

import { cn } from "@/lib/utils";
import { failureText, resetTime } from "./plan-words";

function Marked({
  icon: Mark,
  tone,
  children,
}: {
  icon: Icon;
  tone: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <Mark size={12} aria-hidden className={cn("mr-1 -mt-0.5 inline", tone)} />
      {children}
    </>
  );
}

const GOOD = "text-emerald-600 dark:text-emerald-400";
const WARNING = "text-amber-600 dark:text-amber-400";

/** One line on where a plan stands. The words say it; the color only helps. */
export function PlanStatus({ plan, limited }: { plan: AiPlanView; limited: boolean }) {
  if (plan.workspaceOff) {
    return (
      <Marked icon={IconLockFilled} tone="text-muted-foreground">
        {plan.status === "not_connected" ? "Not connected" : "Connected, but not in use"}
      </Marked>
    );
  }
  switch (plan.status) {
    case "not_connected":
      return "Not connected";
    case "waiting":
      return "Waiting for you to sign in";
    case "failed":
      return (
        <Marked icon={IconAlertTriangleFilled} tone="text-destructive">
          Sign-in failed. {failureText(planName(plan.provider), plan.reason)}
        </Marked>
      );
    case "needs_reconnect":
      return (
        <Marked icon={IconAlertTriangleFilled} tone={WARNING}>
          Sign in again to keep using this plan.
        </Marked>
      );
    case "connected": {
      const label = plan.label ? ` · ${plan.label}` : "";
      if (plan.paused) {
        return (
          <Marked icon={IconPlayerPauseFilled} tone="text-muted-foreground">
            Paused{label}
          </Marked>
        );
      }
      return limited ? (
        <Marked icon={IconClockFilled} tone={WARNING}>
          Limit reached until {resetTime(plan.limitedUntil!)}
          {label}
        </Marked>
      ) : (
        <Marked icon={IconCircleCheckFilled} tone={GOOD}>
          Connected{label}
        </Marked>
      );
    }
  }
}
