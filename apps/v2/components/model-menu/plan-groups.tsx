"use client";

import { useId } from "react";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import { AI_PLAN_PROVIDERS, type AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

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
  models,
  selectedKey,
  onSelect,
}: {
  /** Models on the person's plans. */
  models: ComposerModel[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  return AI_PLAN_PROVIDERS.map((provider) => {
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
