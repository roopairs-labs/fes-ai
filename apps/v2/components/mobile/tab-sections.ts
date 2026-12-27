import type { ModuleFlags } from "@/lib/module-preferences";

/* Which tabs the phone's bar shows and what sits behind More, as plain data
   so tests can read it without a shell. Between them they hold every section
   the desktop sidebar shows. Modules follow the member's choice; Settings
   and the rest never do. */

export type TabKey = "chat" | "history" | "orders" | "integrations" | "more";
export type MoreItem = "agents" | "requests" | "members" | "settings";

export function mobileSections(
  nav: ModuleFlags & { members: boolean },
  incognito: boolean,
): { tabs: TabKey[]; more: MoreItem[] } {
  const tabs: TabKey[] = ["chat"];
  /* Incognito hides history the same way it hides the rail. */
  if (!incognito) tabs.push("history");
  if (nav.orders) tabs.push("orders");
  if (nav.integrations) tabs.push("integrations");
  tabs.push("more");
  const more: MoreItem[] = [];
  if (nav.agents) more.push("agents");
  if (nav.requests) more.push("requests");
  if (nav.members) more.push("members");
  more.push("settings");
  return { tabs, more };
}
