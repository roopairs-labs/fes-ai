"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import {
  IconDeviceDesktopFilled,
  IconMoonFilled,
  IconSunFilled,
  type Icon,
} from "@tabler/icons-react";

import { useAskBeforeBigPastePref, useShowStatsPref } from "@/lib/chat-prefs";
import { useTheme, type Theme } from "@/lib/theme";
import { useUnitsPref, type UnitsPref } from "@/lib/units";
import { SectionErrorBoundary } from "../errors/section-error-boundary";
import { ToggleSwitch } from "../toggle-switch";
import { ChoiceCapsules } from "./choice-capsules";
import { PreferencesField } from "./preferences-field";
import { SettingsCard, SettingsHeader, SettingsRow } from "./settings-rows";
import { SidebarModulesCard } from "./sidebar-modules-card";

const THEME_OPTIONS: { value: Theme; label: string; icon: Icon }[] = [
  { value: "light", label: "Light", icon: IconSunFilled },
  { value: "dark", label: "Dark", icon: IconMoonFilled },
  { value: "system", label: "System", icon: IconDeviceDesktopFilled },
];

const UNITS_OPTIONS: { value: UnitsPref; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "metric", label: "Metric" },
  { value: "imperial", label: "Imperial" },
];

export function GeneralSection() {
  const { user } = useUser();
  const { theme, setTheme } = useTheme();
  const { units, setUnits } = useUnitsPref();
  const syncUnits = useMutation(api.userContext.setUnitsSystem);
  const [showStats, setShowStats] = useShowStatsPref();
  const [askBigPaste, setAskBigPaste] = useAskBeforeBigPastePref();

  /* localStorage is the source of truth; signed-in users also mirror the
     pick to Convex so server-side weather fetches agree. Best-effort — a
     failed sync never blocks the local flip. */
  const changeUnits = (next: UnitsPref) => {
    setUnits(next);
    if (user) void syncUnits({ unitsSystem: next }).catch(() => {});
  };

  return (
    <>
      <SettingsHeader
        title="General"
        description="Theme, units, and how chat works."
      />
      <div className="flex flex-col gap-4">
        <SettingsCard>
          <SettingsRow
            title="Theme"
            description="System matches your device's light or dark setting."
          >
            <ChoiceCapsules
              value={theme}
              onChange={setTheme}
              options={THEME_OPTIONS}
              aria-label="Theme"
            />
          </SettingsRow>
          <SettingsRow
            title="Units"
            description="For temperature and wind in weather answers. Auto goes by your browser's region."
          >
            <ChoiceCapsules
              value={units}
              onChange={changeUnits}
              options={UNITS_OPTIONS}
              aria-label="Units"
            />
          </SettingsRow>
        </SettingsCard>

        <SidebarModulesCard />

        <SettingsCard>
          <SettingsRow
            title="Show stats"
            description="Under each reply, show how long it took and how many tokens the model wrote. A token is about four letters."
            control={
              <ToggleSwitch
                checked={showStats}
                onCheckedChange={setShowStats}
                aria-label="Show stats"
              />
            }
          />
          <SettingsRow
            title="Ask about long pastes"
            description="When you paste a long text, ask whether to attach it as a file. When off, it goes in the message box."
            control={
              <ToggleSwitch
                checked={askBigPaste}
                onCheckedChange={setAskBigPaste}
                aria-label="Ask about long pastes"
              />
            }
          />
        </SettingsCard>

        {/* Memory itself now has its own tab; this is the hand-written half
            of "what Whirl knows about me", so it stays here. */}
        <SettingsCard>
          <SectionErrorBoundary label="Your instructions" variant="inline">
            <PreferencesField />
          </SectionErrorBoundary>
        </SettingsCard>
      </div>
    </>
  );
}
