"use client";

import { useState } from "react";
import { useConvexAuth, useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { RunOutChoice } from "@whirl/backend/convex/aiPlans/tables";

import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { useCachedList } from "@/lib/cached-list";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { useQueryResult } from "@/lib/use-optional-query";
import { SettingsCard, SettingsRow } from "../settings-rows";
import { RunOutPicker } from "./run-out-picker";

/* Settings > Models: what happens when a plan or key runs out. There once a
   person has one that can, and more than one thing to do about it. */
export function RunOutCard() {
  const { isAuthenticated } = useConvexAuth();
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.aiPlans.runOut.setting,
    isAuthenticated && !failed ? {} : "skip",
    "setting for when a plan or key runs out",
  );
  if (request.failed && !failed) setFailed(true);
  const live = request.data;
  /* So the card has its place while the answer is on its way. */
  const cached = useCachedList(
    "run-out-setting",
    live === undefined ? undefined : live ? [live] : [],
  );
  const choose = useMutation(api.aiPlans.runOut.choose).withOptimisticUpdate((store, { choice }) => {
    const current = store.getQuery(api.aiPlans.runOut.setting, {});
    if (current) store.setQuery(api.aiPlans.runOut.setting, {}, { ...current, choice });
  });

  if (failed) {
    return (
      <div className="mb-4">
        <SectionErrorFallback
          label="What happens when a plan or key runs out"
          variant="inline"
          onRetry={() => setFailed(false)}
        />
      </div>
    );
  }
  const setting = cached?.[0];
  if (!setting) return null;

  const save = (choice: RunOutChoice) => {
    choose({ choice }).catch((cause: unknown) => {
      showToast(errorText(cause, "Couldn't save that. Try again?"));
    });
  };

  return (
    <SettingsCard className="mb-6">
      <SettingsRow
        title="When a plan or key runs out"
        wrapTitle
        stackOnPhone
        description="For a plan that has reached its limit, or an OpenAI or Anthropic account that is out of money."
        control={
          <RunOutPicker
            value={setting.choice}
            offers={setting.offers}
            onChange={save}
            disabled={live === undefined}
          />
        }
      />
    </SettingsCard>
  );
}
