// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ModuleFlags } from "@/lib/module-preferences";
import type { SidebarRow } from "./sidebar-row";

/* Which module rows the desktop rail draws and where each one goes. The rail
   runs for real; its data hooks and the panels around the rows are stood in
   for, and only while this file's tests run. */

let active = true;
let nav: ModuleFlags & { team: boolean };
let rows: ComponentProps<typeof SidebarRow>[] = [];
const opened: string[] = [];
const view = new Proxy({}, {
  get: (_, name: string) => (name.startsWith("open") ? () => opened.push(name) : false),
});

/** Swaps some of a module's exports while this file runs, then hands back the real ones. */
async function standIn(path: string, stubs: Record<string, (...args: never[]) => unknown>) {
  const real: Record<string, (...args: never[]) => unknown> = { ...(await import(path)) };
  const swapped = Object.entries(stubs).map(([name, stub]) => [
    name,
    (...args: never[]) => (active ? stub(...args) : real[name](...args)),
  ]);
  mock.module(path, () => ({ ...real, ...Object.fromEntries(swapped) }));
}
await standIn("@/lib/view", { useView: () => view });
await standIn("@/lib/module-preferences-data", { useNavModules: () => nav });
await standIn("@/lib/integrations-data", { useExpiredIntegrations: () => [] });
await standIn("@/components/sidebar-row", { SidebarRow: (row: (typeof rows)[number]) => void rows.push(row) });
await standIn("@/components/page-slide", { PageSlide: ({ one }: { one: ReactNode }) => one });
for (const [path, name] of [
  ["search-modal", "SearchModal"], ["settings/settings-sidebar", "SettingsSidebar"], ["sync-indicator", "SyncIndicator"],
  ["thread-list", "ThreadList"], ["user-button", "UserButton"],
]) await standIn(`@/components/${path}`, { [name]: () => null });
afterAll(() => {
  active = false;
});

const { Sidebar } = await import("./sidebar");

/** Each row's label and what a click on it opens. */
function rail(modules: ModuleFlags) {
  nav = { ...modules, team: true };
  rows = [];
  renderToStaticMarkup(<Sidebar />);
  return rows.map(({ label, onClick }) => {
    opened.length = 0;
    onClick?.({} as never);
    return [label, ...opened];
  });
}

test("the rail shows only the modules a member has, and each opens its own page", () => {
  const always = [["Integrations", "openIntegrations"], ["Agents", "openAgents"]];
  const team = ["Team", "openTeam"];
  const orders = ["Orders", "openOrders"];
  const requests = ["Requests", "openRequests"];
  expect(rail({ orders: true, requests: true })).toEqual([...always, orders, requests, team]);
  expect(rail({ orders: false, requests: true })).toEqual([...always, requests, team]);
  expect(rail({ orders: true, requests: false })).toEqual([...always, orders, team]);
  expect(rail({ orders: false, requests: false })).toEqual([...always, team]);
});
