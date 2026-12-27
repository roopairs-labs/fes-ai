"use client";

import {
  IconPackage,
  IconClipboardList,
  IconDots,
  IconUsersGroup,
  IconHistory,
  IconMessageCircleFilled,
  IconPuzzleFilled,
  IconRobotFace,
  IconSettingsFilled,
  type Icon,
} from "@tabler/icons-react";

import { useIncognitoState } from "@/lib/incognito";
import { useExpiredIntegrations } from "@/lib/integrations-data";
import { MODULES } from "@/lib/module-preferences";
import { useNavModules } from "@/lib/module-preferences-data";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useView } from "@/lib/view";
import { mobileSections, type MoreItem, type TabKey } from "./tab-sections";

/* The phone's navigation. A 20rem drawer is a desktop rail in a costume —
   it hides where you are, it takes a reach to the far corner to open, and
   nothing else on the home screen works that way. The tabs say where you
   are without being asked.
 *
 * Chrome, not surface: it sits outside <main> in the shell's column, wearing
 * the same --background the rail wears on desktop, so the content pane still
 * reads as a panel with a frame around it. Desktop never renders it — the
 * rail is right there. */

type Tab = {
  key: TabKey;
  label: string;
  icon: Icon;
};

const TABS: Tab[] = [
  { key: "chat", label: "Chat", icon: IconMessageCircleFilled },
  /* No filled cut of this one in Tabler, and the outline reads as history
     more clearly than any of the filled clocks do. */
  { key: "history", label: "History", icon: IconHistory },
  { key: "orders", label: "Orders", icon: IconPackage },
  { key: "integrations", label: "Integrations", icon: IconPuzzleFilled },
  { key: "more", label: "More", icon: IconDots },
];

export function MobileTabBar() {
  const {
    agentsOpen,
    requestsOpen,
    openAgents,
    openRequests,
    ordersOpen,
    openOrders,
    settingsOpen,
    integrationsOpen,
    historyOpen,
    openHome,
    openHistory,
    openIntegrations,
    openSettings,
  } = useView();
  const nav = useNavModules();
  const expiredIntegrations = useExpiredIntegrations();
  /* Incognito hides history the same way it hides the rail: the mode is a
     room with no record in it, and a tab straight into the transcript list
     would be the one door that undoes that. */
  const { enabled: incognito } = useIncognitoState();
  const { tabs, more } = mobileSections(nav, incognito);

  /* The same names and glyphs the sidebar rows wear. Members is a page in
     Settings, but its chip there starts off screen on a phone. */
  const moreRows: Record<MoreItem, { label: string; icon: Icon; onClick: () => void }> = {
    agents: { label: MODULES.agents.label, icon: IconRobotFace, onClick: openAgents },
    requests: { label: MODULES.requests.label, icon: IconClipboardList, onClick: openRequests },
    members: { label: "Members", icon: IconUsersGroup, onClick: () => openSettings("members") },
    settings: { label: "Settings", icon: IconSettingsFilled, onClick: () => openSettings() },
  };

  const active: TabKey = ordersOpen
    ? "orders"
    : settingsOpen || agentsOpen || requestsOpen
      ? "more"
      : integrationsOpen
        ? "integrations"
        : historyOpen
          ? "history"
          : "chat";

  const go = (key: Exclude<TabKey, "more">) => {
    switch (key) {
      case "orders":
        return openOrders();
      case "integrations":
        return openIntegrations();
      case "history":
        return openHistory();
      case "chat":
        /* Tapping the tab you're already on goes back to the top of it,
           the way every tab bar does — here that means the open thread
           steps aside for a fresh one. */
        return openHome();
    }
  };

  return (
    <nav
      aria-label="Sections"
      className="mobile-tab-bar flex shrink-0 items-stretch gap-1 border-t border-border bg-background px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] md:hidden"
    >
      {TABS.map((tab) => {
        if (!tabs.includes(tab.key)) return null;
        const { key } = tab;
        const isActive = active === key;
        const TabIcon = tab.icon;
        if (key === "more") {
          return (
            <DropdownMenu key={key}>
              <DropdownMenuTrigger
                aria-label="More sections"
                aria-current={isActive ? "page" : undefined}
                className={`flex flex-1 flex-col items-center gap-1 rounded-xl py-1.5 active:bg-accent-pressed ${
                  isActive ? "font-semibold text-foreground" : "font-medium text-foreground-soft"
                }`}
              >
                <TabIcon size={21} />
                <span className="text-[10.5px]/3 tracking-tight">{tab.label}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end" className="w-48">
                {more.map((item) => {
                  const { label, icon: ItemIcon, onClick } = moreRows[item];
                  return (
                    <DropdownMenuItem key={item} className="min-h-11" onClick={onClick}>
                      <ItemIcon /> {label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          );
        }
        return (
          <button
            key={key}
            type="button"
            aria-current={isActive ? "page" : undefined}
            onClick={() => go(key)}
            /* Snaps between tabs rather than gliding a pill along the row:
               a tab bar is a place you land, not a thing you slide. */
            className={`flex flex-1 cursor-pointer flex-col items-center gap-1 rounded-xl py-1.5 transition-[color,background-color,scale] duration-150 active:scale-[0.94] ${
              isActive
                ? "text-foreground"
                : "text-foreground-soft active:bg-accent-pressed"
            }`}
          >
            <span className="relative flex">
              <TabIcon size={21} />
              {key === "integrations" && expiredIntegrations.length > 0 && (
                <span
                  aria-hidden
                  /* Ringed in the bar's own colour, so it reads as a dot on
                     the icon rather than a smudge in it. */
                  className="absolute -top-0.5 -right-1 size-1.5 rounded-full bg-destructive ring-2 ring-background"
                />
              )}
            </span>
            <span
              className={`text-[10.5px]/3 tracking-tight ${
                isActive ? "font-semibold" : "font-medium"
              }`}
            >
              {tab.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
