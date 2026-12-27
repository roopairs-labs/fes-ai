"use client";

import { MODULE_KEYS, moduleLabels, MODULES, type ModuleKey } from "@/lib/module-preferences";
import { MODULE_ICONS } from "../module-setup/module-option";
import { SettingsCard } from "../settings/settings-rows";
import { ToggleSwitch } from "../toggle-switch";
import { Spinner } from "../ui/spinner";
import { CHANGED_TEXT, isSaving, shownAccess, type MemberAccessView, type ModuleSaves } from "./member-access-model";

/* The Access dialog's body, presentational so tests render it directly.
   Each switch saves on its own; the others stay usable meanwhile. */

export function MemberAccessPanel({
  name,
  view,
  saves,
  onToggle,
}: {
  name: string;
  view: MemberAccessView;
  saves: ModuleSaves;
  onToggle: (module: ModuleKey, enabled: boolean) => void;
}) {
  if (view.kind === "loading") {
    return (
      <p role="status" className="flex items-center gap-2 py-3 text-[13px] text-muted-foreground">
        <Spinner /> Loading access
      </p>
    );
  }
  if (view.kind !== "ready") return <AccessNotice name={name} view={view} />;

  const shown = shownAccess(view.access, saves);
  return (
    <div className="flex flex-col gap-3">
      <SettingsCard>
        {MODULE_KEYS.map((module) => {
          const ModuleIcon = MODULE_ICONS[module];
          const { label, description } = MODULES[module];
          const saving = isSaving(saves, module);
          const save = saves[module];
          return (
            <div key={module} className="px-3 py-2.5" data-module={module} aria-busy={saving}>
              <div className="flex items-center gap-2.5">
                <ModuleIcon size={16} aria-hidden className="shrink-0 text-foreground" />
                <div className="min-w-0 flex-1 text-[13px]/5">
                  <span className="font-medium">{label}</span>
                  <span aria-live="polite" className="text-[12px] text-muted-foreground">
                    {" · "}
                    {saving ? "Saving" : shown[module] ? "Allowed" : "Not allowed"}
                  </span>
                </div>
                <ToggleSwitch
                  checked={shown[module]}
                  disabled={saving}
                  onCheckedChange={(enabled) => onToggle(module, enabled)}
                  aria-label={`Let ${name} use ${label}`}
                />
              </div>
              <p className="mt-0.5 pl-[26px] text-[12px]/4 text-muted-foreground">{description}</p>
              {save?.status === "failed" && (
                <p role="alert" className="mt-1.5 pl-[26px] text-[12px]/4 text-destructive">
                  {save.message}
                </p>
              )}
            </div>
          );
        })}
      </SettingsCard>
      <p className="text-[12px]/[17px] text-muted-foreground [overflow-wrap:anywhere]">
        This sets what {name} may use. What shows in their own menu is still their choice. Making them an
        admin allows all of these, and switching back to Member brings these settings back.
      </p>
    </div>
  );
}

function AccessNotice({
  name,
  view,
}: {
  name: string;
  view: Exclude<MemberAccessView, { kind: "loading" | "ready" }>;
}) {
  const alert = view.kind === "error" || view.kind === "changed";
  return (
    <p
      role={alert ? "alert" : "status"}
      className={`py-3 text-[13px] [overflow-wrap:anywhere] ${view.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}
    >
      {noticeText(name, view)}
    </p>
  );
}

function noticeText(name: string, view: Exclude<MemberAccessView, { kind: "loading" | "ready" }>): string {
  switch (view.kind) {
    case "error":
      return view.message;
    case "gone":
      return `${name} isn't on this team anymore.`;
    case "changed":
      return CHANGED_TEXT;
    case "fixed":
      return view.role === "member"
        ? CHANGED_TEXT
        : `${name} is now ${view.role === "owner" ? "an owner" : "an admin"}, so they can use ${moduleLabels(MODULE_KEYS)}. Admins and owners always can.`;
  }
}
