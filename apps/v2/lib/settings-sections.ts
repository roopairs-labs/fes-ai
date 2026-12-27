/* Shared between the client shell (lib/view.tsx) and the server route
   (app/(shell)/settings/[[...section]]/page.tsx) — no "use client" here,
   or the server page couldn't read the list. */

/** The settings menu, group by group. lib/settings-menu.ts decides who sees
 *  which page. */
export const SETTINGS_GROUPS = [
  {
    label: "Personal",
    sections: [
      "preferences",
      "account",
      "skills",
      "memory",
      "models",
      "usage",
      "billing",
      "extra-usage",
    ],
  },
  { label: "Workspace", sections: ["workspace", "members", "audit-log"] },
  { label: "FES AI staff", sections: ["access-requests"] },
] as const;

export type SettingsSection =
  (typeof SETTINGS_GROUPS)[number]["sections"][number];

export const SETTINGS_SECTIONS = SETTINGS_GROUPS.flatMap<SettingsSection>(
  ({ sections }) => sections,
);

export function isSettingsSection(value: string): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/** What the settings menu calls each one. */
export const SECTION_LABELS: Record<SettingsSection, string> = {
  preferences: "Preferences",
  account: "Account",
  skills: "Skills",
  memory: "Memory",
  models: "Models",
  usage: "Usage",
  billing: "Billing",
  "extra-usage": "Extra usage",
  workspace: "General",
  members: "Members",
  "audit-log": "Audit log",
  "access-requests": "Access requests",
};

/* Tab titles: served initially by the settings route's metadata, kept in
   sync on client navigations by the shell (navigation is pushState-based,
   so the server never gets a chance to swap them). */
export const SECTION_TITLES: Record<SettingsSection, string> = {
  preferences: "Preferences",
  account: "Account settings",
  skills: "Skills",
  memory: "Memory settings",
  models: "Model settings",
  usage: "Usage",
  billing: "Billing settings",
  "extra-usage": "Extra usage",
  workspace: "Workspace settings",
  members: "Members",
  "audit-log": "Audit log",
  "access-requests": "Access requests",
};

/** Preferences lives at the bare /settings; the rest get their own segment. */
export function settingsPath(section: SettingsSection): string {
  return section === "preferences" ? "/settings" : `/settings/${section}`;
}

/** Added to the Models address, opens the part of the page with the
 *  OpenRouter key (lib/use-key-section.ts). */
export const MODEL_KEY_HASH = "#openrouter-key";
