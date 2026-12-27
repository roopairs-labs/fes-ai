import { AppearanceCard } from "./appearance-card";
import { ChatCard } from "./chat-card";
import { SettingsHeader } from "./settings-rows";
import { SidebarModulesCard } from "./sidebar-modules-card";

/* Where Settings opens: how the app looks and works for this person. */
export function PreferencesSection() {
  return (
    <>
      <SettingsHeader
        title="Preferences"
        description="How FES AI looks, what's in your menu, and how chat works."
      />
      <div className="flex flex-col gap-8">
        <AppearanceCard />
        <SidebarModulesCard />
        <ChatCard />
      </div>
    </>
  );
}
