"use client";

import { useState } from "react";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

import { useDeploymentFeatures } from "@/lib/deployment-features";
import { PAYING_FOR_AI_PATH, SIGN_UP_LINK, signUpPlanLine } from "@/lib/paying-for-ai";

/* One line under the sign-up form, while a plan is on for everyone. */
export function SignUpPlanLine({
  known,
}: {
  /** From a page that was built with the answer. Otherwise it's asked for. */
  known?: AiPlanProvider[];
}) {
  const { aiPlans } = useDeploymentFeatures();
  /* Whatever was there when the form came up. A line that arrived later would
     push the form around. */
  const [providers] = useState(known ?? aiPlans ?? []);
  if (!providers.length) return null;

  return (
    <p className="mt-2 text-center text-xs text-balance text-muted-foreground">
      {signUpPlanLine(providers)}{" "}
      {/* A new tab, so that what's typed into the form stays. */}
      <a
        href={PAYING_FOR_AI_PATH}
        target="_blank"
        rel="noreferrer"
        className="font-medium whitespace-nowrap text-foreground underline underline-offset-2"
      >
        {SIGN_UP_LINK}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  );
}
