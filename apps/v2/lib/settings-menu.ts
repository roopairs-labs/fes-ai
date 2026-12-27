"use client";

import { useMemo } from "react";

import {
  useDeploymentFeatures,
  type DeploymentFeatures,
} from "@/lib/deployment-features";
import { SETTINGS_GROUPS, type SettingsSection } from "@/lib/settings-sections";
import { isTeamAdmin, type AccessMe } from "@/lib/team-access";
import { useTeamAccess } from "@/lib/team-context";

/* Which settings pages each person sees. This only decides what to draw: the
   server checks every read and every change by itself. */

type Services = Pick<DeploymentFeatures, "billing" | "memory">;

export type SettingsGroup = { label: string; sections: SettingsSection[] };

function inMenu(
  section: SettingsSection,
  access: AccessMe | undefined,
  services: Services,
): boolean {
  const member = access?.member;
  switch (section) {
    case "memory":
      return services.memory;
    case "billing":
    case "extra-usage":
      return services.billing;
    case "workspace":
    case "audit-log":
      /* Our own staff can be here before they have a workspace to name. */
      return isTeamAdmin(member?.role) && member?.workspaceId != null;
    case "members":
      return member != null;
    case "access-requests":
      return access?.platformAdmin === true;
    default:
      return true;
  }
}

/** The groups that have a page for this person. */
export function settingsMenu(
  access: AccessMe | undefined,
  services: Services,
): SettingsGroup[] {
  return SETTINGS_GROUPS.map(({ label, sections }) => ({
    label,
    sections: sections.filter((section) => inMenu(section, access, services)),
  })).filter(({ sections }) => sections.length > 0);
}

/** What an address opens. A page that isn't in someone's menu opens
 *  Preferences instead. Billing's two stay: with billing off, they say so. */
export function sectionToOpen(
  section: SettingsSection,
  menu: SettingsGroup[],
): SettingsSection {
  if (section === "billing" || section === "extra-usage") return section;
  return menu.some(({ sections }) => sections.includes(section))
    ? section
    : "preferences";
}

export function useSettingsMenu(): SettingsGroup[] {
  const access = useTeamAccess();
  const { billing, memory } = useDeploymentFeatures();
  return useMemo(
    () => settingsMenu(access, { billing, memory }),
    [access, billing, memory],
  );
}
