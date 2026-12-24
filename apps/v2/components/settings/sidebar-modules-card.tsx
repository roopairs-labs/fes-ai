"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";

import {
  ALL_MODULES,
  MODULE_COPY,
  MODULE_KEYS,
  type ModuleKey,
  type ModulePrefs,
} from "@/lib/module-preferences";
import { useModulePrefsState, useSaveModulePrefs } from "@/lib/module-preferences-data";
import { MODULE_ICONS } from "../module-setup/module-option";
import { ToggleSwitch } from "../toggle-switch";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "./settings-rows";

/* The same choice the home chat offers, kept here for good: switch either
   module on or off, or both off for chat only. Each flip updates just that
   switch, preserving changes from other devices. */

export function SidebarModulesCardView({
  value,
  configured,
  busy,
  error,
  onChange,
}: {
  value: ModulePrefs;
  configured: boolean;
  busy: boolean;
  error: string | null;
  onChange: (module: ModuleKey, on: boolean) => void;
}) {
  return (
    <div aria-busy={busy}>
      <SettingsGroupHeader
        title="Sidebar"
        description={
          configured
            ? "Chat is always here and Team stays put. Hidden tools still open from links."
            : "You haven't picked yet, so both show. Chat is always here and Team stays put."
        }
      />
      <SettingsCard>
        {MODULE_KEYS.map((module) => (
          <SettingsRow
            key={module}
            icon={MODULE_ICONS[module]}
            title={MODULE_COPY[module].label}
            description={MODULE_COPY[module].description}
            control={
              <ToggleSwitch
                checked={value[module]}
                disabled={busy}
                onCheckedChange={(on) => onChange(module, on)}
                aria-label={`Show ${MODULE_COPY[module].label} in the sidebar`}
              />
            }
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
  if (!userId || (state.kind !== "configured" && state.kind !== "unconfigured")) return null;
  return (
    <SidebarModulesEditor
      key={`${userId}:${state.workspaceId}`}
      saved={state.kind === "configured" ? state.prefs : ALL_MODULES}
      configured={state.kind === "configured"}
    />
  );
}

function SidebarModulesEditor({ saved, configured }: { saved: ModulePrefs; configured: boolean }) {
  const save = useSaveModulePrefs();
  /* The choice on its way to the server, shown until the query has it. */
  const [pending, setPending] = useState<{ module: ModuleKey; on: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const value = pending ? { ...saved, [pending.module]: pending.on } : saved;

  const onChange = async (module: ModuleKey, on: boolean) => {
    if (pending) return;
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
      configured={configured}
      busy={pending !== null}
      error={error}
      onChange={(module, on) => void onChange(module, on)}
    />
  );
}
