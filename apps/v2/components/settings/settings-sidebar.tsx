"use client";

import {
  IconAdjustmentsFilled,
  IconArrowLeft,
  IconBulbFilled,
  IconChartPieFilled,
  IconCoinFilled,
  IconCreditCardFilled,
  IconListDetailsFilled,
  IconSettingsFilled,
  IconSparklesFilled,
  IconUserFilled,
  IconUserQuestion,
  IconUsersGroup,
  type Icon,
} from "@tabler/icons-react";

import { IconBrainFilled } from "@/components/icons/brain-filled";
import { useSettingsMenu } from "@/lib/settings-menu";
import { SECTION_LABELS } from "@/lib/settings-sections";
import { useView, type SettingsSection } from "@/lib/view";
import { SidebarRow } from "../sidebar-row";

const ICONS: Record<SettingsSection, Icon> = {
  preferences: IconAdjustmentsFilled,
  account: IconUserFilled,
  skills: IconBulbFilled,
  memory: IconBrainFilled,
  models: IconSparklesFilled,
  usage: IconChartPieFilled,
  billing: IconCreditCardFilled,
  "extra-usage": IconCoinFilled,
  workspace: IconSettingsFilled,
  members: IconUsersGroup,
  "audit-log": IconListDetailsFilled,
  "access-requests": IconUserQuestion,
};

/* The sidebar's settings face: same rail, same pitch as the chats face —
   Back sits in the New pill's slot, and each group has a heading like the
   chat list's dates, with its rows on the shared 2px seams (hit areas
   splitting each seam 1px/1px, the last row bleeding into the gap below).
   On the collapsed rail the headings fade and keep their space, so the icons
   stay where they are. The active section keeps its pill lit. */
export function SettingsSidebar({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  const { section, setSection, closeSettings } = useView();
  const menu = useSettingsMenu();

  return (
    <>
      <SidebarRow
        icon={IconArrowLeft}
        label="Back"
        className="before:-top-1 before:-bottom-px"
        onClick={() => {
          closeSettings();
          onNavigate?.();
        }}
      />
      <nav className="flex flex-col gap-2">
        {menu.map(({ label, sections }) => (
          <div key={label} role="group" aria-label={label}>
            <div
              aria-hidden
              className="flex h-5 items-center px-2.5 text-[10.5px]/4 font-medium whitespace-nowrap text-muted-foreground transition-[opacity,visibility] duration-150 sidebar-collapsed:invisible sidebar-collapsed:opacity-0"
            >
              {label}
            </div>
            <div className="flex flex-col gap-0.5">
              {sections.map((key) => (
                <SidebarRow
                  key={key}
                  icon={ICONS[key]}
                  label={SECTION_LABELS[key]}
                  active={section === key}
                  className="before:-top-px before:-bottom-px last:before:-bottom-1"
                  onClick={() => {
                    setSection(key);
                    onNavigate?.();
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </nav>
    </>
  );
}
