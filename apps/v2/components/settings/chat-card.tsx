"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { useAskBeforeBigPastePref, useShowStatsPref } from "@/lib/chat-prefs";
import { useShowSuggestionsPref } from "@/lib/home-prefs";
import { useUnitsPref, type UnitsPref } from "@/lib/units";
import { SectionErrorBoundary } from "../errors/section-error-boundary";
import { ToggleSwitch } from "../toggle-switch";
import { ChoiceCapsules } from "./choice-capsules";
import { PreferencesField } from "./preferences-field";
import { SettingsCard, SettingsGroupHeader, SettingsRow } from "./settings-rows";

const UNITS_OPTIONS: { value: UnitsPref; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "metric", label: "Metric" },
  { value: "imperial", label: "Imperial" },
];

export function ChatCard() {
  const { user } = useUser();
  const { units, setUnits } = useUnitsPref();
  const syncUnits = useMutation(api.userContext.setUnitsSystem);
  const [showSuggestions, setShowSuggestions] = useShowSuggestionsPref();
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
    <section>
      <SettingsGroupHeader title="Chat" />
      <SettingsCard>
        {/* What Memory remembers by itself has its own page; this is the half
            people write. */}
        <SectionErrorBoundary label="Your instructions" variant="inline">
          <PreferencesField />
        </SectionErrorBoundary>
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
    </section>
  );
}
