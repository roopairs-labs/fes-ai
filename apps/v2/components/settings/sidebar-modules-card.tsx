"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";

import {
  ALL_MODULES,
  MODULE_KEYS,
  MODULES,
  type ModuleKey,
  type ModulePrefs,
} from "@/lib/module-preferences";
import { useModulePrefsState, useSaveModulePrefs } from "@/lib/module-preferences-data";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { MODULE_ICONS } from "../module-setup/module-option";
import { ToggleSwitch } from "../toggle-switch";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "./settings-rows";

/* The same choice the home chat offers, kept here for good: switch any
   module on or off, or all of them off for chat only. Each flip updates just that
   switch, preserving changes from other devices. */

export function SidebarModulesCardView({
  value,
  allowed = ALL_MODULES,
  configured,
  busy,
  error,
  onChange,
}: {
  value: ModulePrefs;
  allowed?: ModulePrefs;
  configured: boolean;
  busy: boolean;
  error: string | null;
  onChange: (module: ModuleKey, on: boolean) => void;
}) {
  return (
    <div aria-busy={busy}>
      <SettingsGroupHeader
        title="Menu"
        description={
          MODULE_KEYS.some((module) => !allowed[module])
            ? "Your workspace admin controls access. You can hide tools you have access to."
            : configured
              ? "Chat is always here and Team stays put. Hidden tools still open from links."
              : "You haven't picked yet, so everything shows. Chat is always here and Team stays put."
        }
      />
      <SettingsCard>
        {MODULE_KEYS.map((module) => (
          <SettingsRow
            key={module}
            icon={MODULE_ICONS[module]}
            title={MODULES[module].label}
            description={allowed[module] ? MODULES[module].description : "Ask your workspace admin for access."}
            control={allowed[module] ? (
              <ToggleSwitch
                checked={value[module]}
                disabled={busy}
                onCheckedChange={(on) => onChange(module, on)}
                aria-label={`Show ${MODULES[module].label} in the menu`}
              />
            ) : (
              <span className="text-xs text-muted-foreground">Restricted</span>
            )}
          />
        ))}
      </SettingsCard>
      {error && (
        <p role="alert" className="mt-2 px-1 text-[12.5px] text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Renders nothing for anyone without module preferences to set, and
 *  while the saved choice is still loading (no switch that might lie). */
export function SidebarModulesCard() {
  const state = useModulePrefsState();
  const { userId } = useAuth();
  const allowed = useWorkspaceModules();
  if (!userId || state.kind === "ineligible" || allowed.kind === "ineligible") return null;
  if (allowed.kind === "unavailable") {
    return <p role="status" className="px-1 text-sm text-muted-foreground">Couldn’t check which tools you can use. Refresh to try again.</p>;
  }
  if (allowed.kind !== "ready" || state.kind === "loading") return null;
  return (
    <SidebarModulesEditor
      key={`${userId}:${state.workspaceId}`}
      allowed={allowed}
      saved={state.kind === "configured" ? state.prefs : ALL_MODULES}
      configured={state.kind === "configured"}
    />
  );
}

function SidebarModulesEditor({ saved, configured, allowed }: { saved: ModulePrefs; configured: boolean; allowed: ModulePrefs }) {
  const save = useSaveModulePrefs();
  /* The choice on its way to the server, shown until the query has it. */
  const [pending, setPending] = useState<{ module: ModuleKey; on: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const value = pending ? { ...saved, [pending.module]: pending.on } : saved;

  const onChange = async (module: ModuleKey, on: boolean) => {
    if (pending || !allowed[module]) return;
    setPending({ module, on });
    setError(null);
    try {
      await save({ kind: "toggle", module, visible: on });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(null);
    }
  };

  return (
    <SidebarModulesCardView
      value={value}
      allowed={allowed}
      configured={configured}
      busy={pending !== null}
      error={error}
      onChange={(module, on) => void onChange(module, on)}
    />
  );
}
