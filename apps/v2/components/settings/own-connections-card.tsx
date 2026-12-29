"use client";

import { useState } from "react";
import { useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { teamErrorText } from "@/lib/team-access";
import { showToast } from "@/lib/toasts";
import { useQueryResult } from "@/lib/use-optional-query";
import { ToggleSwitch } from "../toggle-switch";
import { SettingsCard, SettingsRow } from "./settings-rows";

const TITLE = "Members can connect their own plans and keys";

/* Settings > Workspace: whether members may bring their own AI plans and keys.
   Not there while there is nothing of that kind to bring. */
export function OwnConnectionsCard({ workspaceId }: { workspaceId: Id<"workspaces"> }) {
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.membership.workspaceSettings.ownConnections,
    failed ? "skip" : {},
    "own plans and keys setting",
  );
  if (request.failed && !failed) setFailed(true);
  const save = useMutation(api.membership.workspaceSettings.setOwnConnections).withOptimisticUpdate(
    (store, { allowed }) => store.setQuery(api.membership.workspaceSettings.ownConnections, {}, { allowed }),
  );
  if (!request.data) return null;

  return (
    <SettingsCard className="mt-4">
      <SettingsRow
        title={TITLE}
        wrapTitle
        description="When this is off, their AI plans and keys aren't used. Nothing is deleted, and they can still remove them."
        control={
          <ToggleSwitch
            aria-label={TITLE}
            checked={request.data.allowed}
            onCheckedChange={(allowed) => {
              save({ expectedWorkspaceId: workspaceId, allowed }).catch((cause: unknown) => {
                showToast(teamErrorText(cause, "Couldn't save that. Try again?"));
              });
            }}
          />
        }
      />
    </SettingsCard>
  );
}
