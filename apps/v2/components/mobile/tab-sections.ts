/* Which tabs the phone's bar shows and what sits behind More, as plain data
   so tests can read it without a shell. Orders and Requests follow the
   member's module choice; Team, Settings and the rest never do. */

export type TabKey = "chat" | "history" | "orders" | "integrations" | "settings";
export type MoreItem = "requests" | "team" | "settings";

export function mobileSections(
  nav: { orders: boolean; requests: boolean; team: boolean },
  incognito: boolean,
): { tabs: TabKey[]; more: MoreItem[] | null } {
  const tabs: TabKey[] = ["chat"];
  /* Incognito hides history the same way it hides the rail. */
  if (!incognito) tabs.push("history");
  if (nav.orders) tabs.push("orders");
  tabs.push("integrations", "settings");
  /* On a team, the last tab is More: requests (if chosen), Team, Settings. */
  const more: MoreItem[] | null = nav.team
    ? [...(nav.requests ? (["requests"] as const) : []), "team", "settings"]
    : null;
  return { tabs, more };
}
