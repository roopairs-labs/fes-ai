"use client";

import { StoreTabs } from "@/components/integrations/store-tabs";
import { useSettingsMenu } from "@/lib/settings-menu";
import { SECTION_LABELS } from "@/lib/settings-sections";
import { useView } from "@/lib/view";

/* Section navigation for a phone. On a desktop the sections are rows in
   the rail; there is no rail here, and the tab bar's Settings tab can only
   land you in one of them — so the rest have to be reachable from inside.
 *
 * Chips in a scroller rather than a second full-page index: it keeps every
 * section one tap away instead of two, it's the control the store already
 * uses, and it doesn't need a back affordance invented for it. The strip
 * keeps the selected chip in view itself. */

/* Chips have no group headings to say whose "General" it is. */
const CHIP_LABELS = { ...SECTION_LABELS, workspace: "Workspace" };

export function SectionStrip() {
  const { section, setSection } = useView();
  const sections = useSettingsMenu().flatMap((group) => group.sections);

  return (
    <StoreTabs
      value={section}
      onChange={setSection}
      tabs={sections.map((key) => ({ value: key, label: CHIP_LABELS[key] }))}
      glide={false}
      nav
      label="Settings"
      /* Bleeds into the pane's px-4 so the row of chips runs edge to edge
         and reads as scrollable, with the padding restored inside. The
         padding above and below is for the chips' outline, which would be
         cut off otherwise. */
      className="-mx-4 -mt-0.5 mb-5 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] md:hidden"
    />
  );
}
