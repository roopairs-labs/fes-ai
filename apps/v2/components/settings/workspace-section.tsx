"use client";

import { useAuth } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { teamErrorText } from "@/lib/team-access";
import { useTeamMember } from "@/lib/team-context";
import { CompanyKeyCard } from "./company-key-card";
import { OwnConnectionsCard } from "./own-connections-card";
import { SavedNameRow } from "./saved-name-row";
import { SettingsCard, SettingsHeader } from "./settings-rows";

/** What owners and admins can change about the workspace itself. */
export function WorkspaceSection() {
  const { userId } = useAuth();
  const member = useTeamMember();
  const rename = useMutation(api.membership.workspaceSettings.rename);
  if (!member?.workspaceId) return null;

  const expectedWorkspaceId = member.workspaceId as Id<"workspaces">;
  return (
    <>
      <SettingsHeader
        title="Workspace"
        description="What your workspace is called. Your team sees this name, and so does anyone you invite."
      />
      <SettingsCard>
        <SavedNameRow
          id={`${userId}:${expectedWorkspaceId}:name`}
          label="Name"
          autoComplete="organization"
          className="w-52 sm:w-72"
          stored={member.workspaceName}
          save={(name) => rename({ expectedWorkspaceId, name })}
          problem="Couldn't save the name."
          explain={teamErrorText}
        />
        <CompanyKeyCard />
      </SettingsCard>
      <OwnConnectionsCard workspaceId={expectedWorkspaceId} />
    </>
  );
}
