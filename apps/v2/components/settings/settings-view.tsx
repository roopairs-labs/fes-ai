"use client";

import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";

import { paneFlip } from "@/lib/motion";
import { sectionToOpen, useSettingsMenu } from "@/lib/settings-menu";
import { settingsPath } from "@/lib/settings-sections";
import { useEscapeToLeave } from "@/lib/use-escape-to-leave";
import { useView } from "@/lib/view";
import { AccountSection } from "./account-section";
import { BillingSection } from "./billing-section";
import { ExtraUsageSection } from "./extra-usage/extra-usage-section";
import { MemorySection } from "./memory/memory-section";
import { ModelsSection } from "./models-section";
import { PreferencesSection } from "./preferences-section";
import { SectionStrip } from "./section-strip";
import { SkillsSection } from "./skills/skills-section";
import { UsageSection } from "./usage/usage-section";
import { WorkspaceSection } from "./workspace-section";
import { SectionErrorBoundary } from "../errors/section-error-boundary";
import { AccessRequestsSection } from "../team/access-requests-section";
import { MembersSection } from "../team/members-section";

const SECTION_VIEWS = {
  preferences: PreferencesSection,
  account: AccountSection,
  skills: SkillsSection,
  memory: MemorySection,
  models: ModelsSection,
  usage: UsageSection,
  billing: BillingSection,
  "extra-usage": ExtraUsageSection,
  workspace: WorkspaceSection,
  members: MembersSection,
  "access-requests": AccessRequestsSection,
} as const;

/* The settings face of the content pane. Section swaps ride the shared
   pane flip, so hopping between sidebar rows feels like the rest of the app
   rather than a hard cut. */
export function SettingsView() {
  const { settingsOpen, section, closeSettings } = useView();
  const pane = useRef<HTMLDivElement>(null);

  /* A link can lead to a page this person doesn't have, and a page can go
     away while it's open: an admin becomes a member, say. */
  const shown = sectionToOpen(section, useSettingsMenu());
  useEffect(() => {
    if (settingsOpen && shown !== section)
      window.history.replaceState(null, "", settingsPath(shown));
  }, [settingsOpen, shown, section]);

  useEscapeToLeave(settingsOpen, pane, closeSettings);

  const Section = SECTION_VIEWS[shown];

  return (
    <div
      ref={pane}
      className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6"
    >
      {/* h-fit, or the flex stretch pins this box at pane height and the
          pb-16 lands mid-content — clipping the last card's bottom edge. */}
      <div className="mx-auto h-fit w-full max-w-2xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        {/* Outside the AnimatePresence: the strip is the thing doing the
            switching, so it must not flip along with what it switches. */}
        <SectionStrip />
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div key={shown} {...paneFlip}>
            <SectionErrorBoundary label="This section" resetKey={shown}>
              <Section />
            </SectionErrorBoundary>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
