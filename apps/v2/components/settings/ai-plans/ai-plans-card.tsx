"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import { planName } from "@whirl/backend/convex/aiPlans/providers";

import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "../settings-rows";
import { ConnectDialog, type Asking } from "./connect-dialog";
import { PlanRow } from "./plan-row";
import { PlanUsagePlaceholder } from "./plan-usage";
import { useAiPlans } from "./use-ai-plans";

/* Settings > Models: the AI plans a person can connect. Not there at all while
   no provider is switched on for them. */
export function AiPlansCard() {
  const { plans, expected, limits, failed, retry, connect, giveUp, cancel, disconnect, setPaused } =
    useAiPlans();
  const [asking, setAsking] = useState<Asking | null>(null);

  /* A page that's left stays mounted off screen, and the dialog would still be
     on top of the next one. */
  const pathname = usePathname();
  const [page, setPage] = useState(pathname);
  if (page !== pathname) {
    setPage(pathname);
    setAsking(null);
  }

  if (failed) {
    return (
      <div className="mb-4">
        <SectionErrorFallback label="Your AI plans" variant="inline" onRetry={retry} />
      </div>
    );
  }
  if (!(plans ?? expected).length) return null;

  const attempt = (action: Promise<unknown>, fallback: string) => {
    action.catch((cause: unknown) => showToast(errorText(cause, fallback)));
  };

  return (
    <div className="mb-6">
      <SettingsGroupHeader
        title="Your AI plans"
        description={
          plans?.some((plan) => plan.workspaceOff)
            ? "Your workspace turned off using your own plans. Nothing was deleted."
            : "Use a plan you already pay for."
        }
      />
      <SettingsCard>
        {!plans &&
          expected.map((provider) => (
            <SettingsRow key={provider} title={planName(provider)} description={"\u00a0"}>
              {limits[provider] ? <PlanUsagePlaceholder lines={limits[provider]} /> : null}
            </SettingsRow>
          ))}
        {plans?.map((plan) => {
          const { provider } = plan;
          const name = planName(provider);
          return (
            <PlanRow
              key={provider}
              plan={plan}
              onConnect={() => setAsking({ provider, open: true })}
              onCancel={() => attempt(cancel(provider), `Couldn't cancel the ${name} sign-in. Try again?`)}
              onDisconnect={() => attempt(disconnect(provider), `Couldn't disconnect ${name}. Try again?`)}
              onPause={(paused) =>
                attempt(
                  setPaused(provider, paused),
                  `Couldn't ${paused ? "pause" : "resume"} ${name}. Try again?`,
                )
              }
            />
          );
        })}
      </SettingsCard>
      <ConnectDialog
        asking={asking}
        onConnect={connect}
        onCancel={giveUp}
        onClose={() => setAsking((current) => current && { ...current, open: false })}
      />
    </div>
  );
}
