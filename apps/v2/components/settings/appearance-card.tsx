"use client";

import {
  IconDeviceDesktopFilled,
  IconMoonFilled,
  IconRestore,
  IconSunFilled,
  type Icon,
} from "@tabler/icons-react";

import { accentLabel, DEFAULT_ACCENT, useAccent } from "@/lib/accent";
import { useTheme, type Theme } from "@/lib/theme";
import { DEFAULT_TINT, useCanvasTint } from "@/lib/tint";
import { ToggleSwitch } from "../toggle-switch";
import { Button } from "../ui/button";
import { AccentPicker } from "./accent-picker";
import { ChoiceCapsules } from "./choice-capsules";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "./settings-rows";
import { TintPicker } from "./tint-picker";

const THEME_OPTIONS: { value: Theme; label: string; icon: Icon }[] = [
  { value: "light", label: "Light", icon: IconSunFilled },
  { value: "dark", label: "Dark", icon: IconMoonFilled },
  { value: "system", label: "System", icon: IconDeviceDesktopFilled },
];

export function AppearanceCard() {
  const { theme, setTheme } = useTheme();
  const { accent, setAccent } = useAccent();
  const { tint, setTint } = useCanvasTint();

  return (
    <section>
      <SettingsGroupHeader title="Appearance" />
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
          title="Accent color"
          description={`The color of buttons, switches, and highlights. Now set to ${accentLabel(accent)}.`}
        >
          <AccentPicker
            value={accent}
            onChange={setAccent}
            aria-label="Accent color"
          />
        </SettingsRow>
        <SettingsRow
          title="Background color"
          description="Colors the sidebar, with a lighter tint on everything else."
          control={
            <ToggleSwitch
              checked={tint.enabled}
              onCheckedChange={(enabled) => setTint({ ...tint, enabled })}
              aria-label="Background color"
            />
          }
        >
          {tint.enabled && <TintPicker tint={tint} onChange={setTint} />}
        </SettingsRow>
        <SettingsRow
          title="Reset colors"
          description={`Goes back to ${accentLabel(DEFAULT_ACCENT)}, with no background color.`}
          control={
            <Button
              variant="secondary"
              disabled={accent === DEFAULT_ACCENT && !tint.enabled}
              onClick={() => {
                setAccent(DEFAULT_ACCENT);
                setTint(DEFAULT_TINT);
              }}
            >
              <IconRestore size={16} />
              Reset
            </Button>
          }
        />
      </SettingsCard>
    </section>
  );
}
