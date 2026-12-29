"use client";

import { useState } from "react";
import type { AiPlanView } from "@whirl/backend/convex/aiPlans/connections";
import { planName } from "@whirl/backend/convex/aiPlans/providers";

import { Button } from "@/components/ui/button";
import { ArmRemoveButton } from "../arm-remove-button";
import { SettingsRow } from "../settings-rows";
import { PlanStatus } from "./plan-status";
import { planAnnouncement } from "./plan-words";
import { SignInCode } from "./sign-in-code";
import { useKeepFocus } from "./use-keep-focus";
import { useTimeLeft } from "./use-time-left";

export type PlanActions = {
  /** Opens the notice, which comes before every sign-in. */
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
};

/* What a screen reader is told when the plan changes while the page is open.
   Nothing on arrival: the row can be read then. */
function Announcement({ text }: { text: string }) {
  const [arrivedWith] = useState(text);
  const [changed, setChanged] = useState(false);
  if (!changed && text !== arrivedWith) setChanged(true);
  return (
    <p role="status" className="sr-only">
      {changed ? text : ""}
    </p>
  );
}

function PlanControls({ plan, onConnect, onDisconnect }: { plan: AiPlanView } & PlanActions) {
  const name = planName(plan.provider);
  const start = (verb: string, label: string) => (
    <Button variant="secondary" size="sm" aria-label={label} onClick={onConnect}>
      {verb}
    </Button>
  );
  const disconnect = <ArmRemoveButton label={name} verb="Disconnect" onRemove={onDisconnect} />;

  switch (plan.status) {
    case "not_connected":
      return start("Connect", `Connect ${name}`);
    case "waiting":
      return null;
    case "failed":
      return start("Try again", `Try again with ${name}`);
    case "connected":
      return disconnect;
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
  const focus = useKeepFocus(plan.status);

  return (
    <div {...focus} role="group" aria-label={`${name} plan`} data-plan={plan.provider}>
      <SettingsRow
        title={name}
        description={<PlanStatus plan={plan} limited={limited} />}
        control={<PlanControls plan={plan} {...actions} />}
      >
        {plan.status === "waiting" && <SignInCode plan={plan} onCancel={actions.onCancel} />}
      </SettingsRow>
      <Announcement text={planAnnouncement(plan)} />
    </div>
  );
}
