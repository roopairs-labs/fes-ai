"use client";

import { IconRestore } from "@tabler/icons-react";

import { accentLabel, DEFAULT_ACCENT, useAccent } from "@/lib/accent";
import { useShowSuggestionsPref } from "@/lib/home-prefs";
import { DEFAULT_TINT, useCanvasTint } from "@/lib/tint";
import { ToggleSwitch } from "../toggle-switch";
import { Button } from "../ui/button";
import { AccentPicker } from "./accent-picker";
import { SettingsCard, SettingsHeader, SettingsRow } from "./settings-rows";
import { TintPicker } from "./tint-picker";

export function PersonalizationSection() {
  const { accent, setAccent } = useAccent();
  const { tint, setTint } = useCanvasTint();
  const [showSuggestions, setShowSuggestions] = useShowSuggestionsPref();

  const isDefault =
    accent === DEFAULT_ACCENT && !tint.enabled && showSuggestions;
  const reset = () => {
    setAccent(DEFAULT_ACCENT);
    setTint(DEFAULT_TINT);
    setShowSuggestions(true);
  };

  return (
    <>
      <SettingsHeader
        title="Personalization"
        description="The colors you see, and what shows on the home page."
      />
      <div className="flex flex-col gap-4">
        <SettingsCard>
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
        </SettingsCard>

        <SettingsCard>
          <SettingsRow
            title="Home suggestions"
            description="Example questions under the message box on the home page."
            control={
              <ToggleSwitch
                checked={showSuggestions}
                onCheckedChange={setShowSuggestions}
                aria-label="Home suggestions"
              />
            }
          />
        </SettingsCard>

        <SettingsCard>
          <SettingsRow
            title="Reset personalization"
            description={`Goes back to ${accentLabel(DEFAULT_ACCENT)}, no background color, and home suggestions on.`}
            control={
              <Button variant="secondary" disabled={isDefault} onClick={reset}>
                <IconRestore size={16} />
                Reset
              </Button>
            }
          />
        </SettingsCard>
      </div>
    </>
  );
}
