// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ALL_MODULES, NO_MODULES, type ModuleFlags } from "@/lib/module-preferences";
import type { SidebarRow } from "./sidebar-row";

/* Which module rows the desktop rail draws, where each one goes and which one
   says "you are here". The rail runs for real; its data hooks and the panels
   around the rows are stood in for, and only while this file's tests run. */

let active = true;
let page = "";
let nav: ModuleFlags & { team: boolean };
let rows: ComponentProps<typeof SidebarRow>[] = [];
let expired: { name: string }[] = [];
const opened: string[] = [];
const view = new Proxy({}, {
  get: (_, name: string) => (name.startsWith("open") ? () => opened.push(name) : name === `${page}Open`),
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
await standIn("@/lib/integrations-data", { useExpiredIntegrations: () => expired });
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
  const integrations = ["Integrations", "openIntegrations"];
  const team = ["Team", "openTeam"];
  const agents = ["Agents", "openAgents"];
  const orders = ["Orders", "openOrders"];
  const requests = ["Service requests", "openRequests"];
  expect(rail(ALL_MODULES)).toEqual([integrations, agents, orders, requests, team]);
  expect(rail({ ...ALL_MODULES, integrations: false })).toEqual([agents, orders, requests, team]);
  expect(rail({ ...ALL_MODULES, agents: false })).toEqual([integrations, orders, requests, team]);
  expect(rail({ ...ALL_MODULES, orders: false })).toEqual([integrations, agents, requests, team]);
  expect(rail({ ...ALL_MODULES, requests: false })).toEqual([integrations, agents, orders, team]);
  expect(rail(NO_MODULES)).toEqual([team]);
});

test("an app that needs signing in again marks the Integrations row, and nothing once that row is gone", () => {
  const marked = (modules: ModuleFlags) => {
    rail(modules);
    return rows.filter((row) => row.alert).map((row) => row.label);
  };
  expect(marked(ALL_MODULES)).toEqual([]);
  expired = [{ name: "Gmail" }];
  expect(marked(ALL_MODULES)).toEqual(["Integrations"]);
  expect(marked({ ...ALL_MODULES, integrations: false })).toEqual([]);
  expired = [];
});

test("a row lights up on the page it opens, and on no other", () => {
  for (const [label, opens] of rail(ALL_MODULES)) {
    page = opens!.replace("open", "").toLowerCase();
    rail(ALL_MODULES);
    expect([page, ...rows.filter((row) => row.active).map((row) => row.label)]).toEqual([page, label!]);
  }
  page = "";
});
