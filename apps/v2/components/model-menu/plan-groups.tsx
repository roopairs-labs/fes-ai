"use client";

import { useId } from "react";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

import type { ComposerModel } from "@/lib/models";
import { ModelRow } from "./model-row";

/* "Your ChatGPT plan" and its models, one group for each connected plan. */

function PlanGroup({
  provider,
  models,
  selectedKey,
  onSelect,
}: {
  provider: AiPlanProvider;
  models: ComposerModel[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId}>
      <div id={headingId} className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
        Your {planName(provider)} plan
      </div>
      {models.map((model) => (
        <ModelRow
          key={model.key}
          model={model}
          selected={model.key === selectedKey}
          onSelect={() => onSelect(model.key)}
        />
      ))}
    </div>
  );
}

export function PlanGroups({
  providers,
  models,
  selectedKey,
  onSelect,
}: {
  /** The person's plans, in their order. */
  providers: AiPlanProvider[];
  /** Models on the person's plans. */
  models: ComposerModel[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  /* The groups come in the order of the person's plans. A search ranks the
     models inside them, not the groups. */
  return providers.map((provider) => {
    const planModels = models.filter(({ own }) => own?.provider === provider);
    if (planModels.length === 0) return null;
    return (
      <PlanGroup
        key={provider}
        provider={provider}
        models={planModels}
        selectedKey={selectedKey}
        onSelect={onSelect}
      />
    );
  });
}
