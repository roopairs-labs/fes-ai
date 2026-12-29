"use client";

import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planName } from "@whirl/backend/convex/aiPlans/providers";

import { Button } from "@/components/ui/button";
import { ArmRemoveButton } from "../arm-remove-button";
import { ChangeAnnouncement } from "../change-announcement";
import { PauseButton } from "../pause-button";
import { SettingsRow } from "../settings-rows";
import { PlanStatus } from "./plan-status";
import { PlanUsage, useCurrentLimits } from "./plan-usage";
import { planAnnouncement } from "./plan-words";
import { SignInCode } from "./sign-in-code";
import { useKeepFocus } from "./use-keep-focus";
import { useTimeLeft } from "./use-time-left";

export type PlanActions = {
  /** Opens the notice, which comes before every sign-in. */
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
  onPause?: (paused: boolean) => void;
};

function PlanControls({ plan, onConnect, onDisconnect, onPause }: { plan: AiPlanView } & PlanActions) {
  const name = planName(plan.provider);
  const start = (verb: string, label: string) => (
    <Button variant="secondary" size="sm" aria-label={label} onClick={onConnect}>
      {verb}
    </Button>
  );
  const disconnect = <ArmRemoveButton label={name} verb="Disconnect" onRemove={onDisconnect} />;

  /* Where the workspace doesn't allow it, leaving is all there is to do. */
  if (plan.workspaceOff) {
    return plan.status === "connected" || plan.status === "needs_reconnect" ? disconnect : null;
  }

  switch (plan.status) {
    case "not_connected":
      return start("Connect", `Connect ${name}`);
    case "waiting":
      return null;
    case "failed":
      return start("Try again", `Try again with ${name}`);
    case "connected":
      return (
        <div className="flex items-center gap-1">
          {onPause && <PauseButton label={name} paused={plan.paused === true} onChange={onPause} />}
          {disconnect}
        </div>
      );
    case "needs_reconnect":
      return (
        <div className="flex items-center gap-1">
          {start("Reconnect", `Reconnect ${name}`)}
          {disconnect}
        </div>
      );
  }
}

export function PlanRow({ plan, ...actions }: { plan: AiPlanView } & PlanActions) {
  const name = planName(plan.provider);
  const limitedUntil = plan.status === "connected" ? (plan.limitedUntil ?? 0) : 0;
  const limited = useTimeLeft(limitedUntil) > 0;
  const paused = plan.status === "connected" && plan.paused === true;
  const focus = useKeepFocus(`${plan.status}:${plan.workspaceOff === true}:${paused}`);
  const limits = useCurrentLimits(plan.status === "connected" && !plan.workspaceOff ? plan.usage : undefined);

  return (
    <div {...focus} role="group" aria-label={`${name} plan`} data-plan={plan.provider}>
      <SettingsRow
        title={name}
        description={<PlanStatus plan={plan} limited={limited} />}
        control={<PlanControls plan={plan} {...actions} />}
      >
        {plan.status === "waiting" ? (
          <SignInCode plan={plan} onCancel={actions.onCancel} />
        ) : (
          limits.length > 0 && <PlanUsage windows={limits} />
        )}
      </SettingsRow>
      <ChangeAnnouncement text={planAnnouncement(plan)} />
    </div>
  );
}
