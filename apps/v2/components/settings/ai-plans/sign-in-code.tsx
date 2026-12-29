"use client";

import { IconExternalLink } from "@tabler/icons-react";
import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planName } from "@whirl/backend/convex/aiPlans/providers";

import { CopyField } from "@/components/copy-field";
import { Button, buttonVariants } from "@/components/ui/button";
import { minutesAndSeconds } from "./plan-words";
import { useTimeLeft } from "./use-time-left";

type Waiting = Extract<AiPlanView, { status: "waiting" }>;

/* Not announced: a screen reader would say it every second. */
function TimeLeft({ until }: { until: number }) {
  const left = useTimeLeft(until, 1000);
  return (
    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
      {left > 0 ? `${minutesAndSeconds(left)} left` : "Code ran out"}
    </span>
  );
}

/** A sign-in that is waiting for the person to type the code on the provider's page. */
export function SignInCode({ plan, onCancel }: { plan: Waiting; onCancel: () => void }) {
  const name = planName(plan.provider);
  return (
    <div className="space-y-3">
      <p className="text-[13px]/[18px] text-muted-foreground">
        Copy this code, open the sign-in page and enter it there.
      </p>
      <div className="flex flex-wrap gap-2">
        <CopyField value={plan.userCode} label={`Your ${name} code`} action="Copy" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={plan.verificationUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants()}
        >
          Open sign-in page
          <IconExternalLink aria-hidden />
        </a>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <TimeLeft until={plan.expiresAt} />
      </div>
      {plan.provider === "chatgpt" && (
        <p className="text-xs/5 text-muted-foreground">
          If ChatGPT refuses the code, allow device sign-in in ChatGPT Settings &gt; Security.
        </p>
      )}
    </div>
  );
}
