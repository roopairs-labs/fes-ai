// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ALL_MODULES } from "@/lib/module-preferences";

/* Where the phone's More menu goes, and which tab says "you are here". The
   bar runs for real; its data hooks are stood in for, and the menu is drawn
   open, only while this file's tests run. */

let active = true;
let page = "";
let clicks: Record<string, () => void> = {};
const opened: string[] = [];
const view = new Proxy({}, {
  get: (_, name: string) =>
    name.startsWith("open") ? (...args: string[]) => opened.push([name, ...args].join(" ")) : name === `${page}Open`,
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
const words = (node: ReactNode) => renderToStaticMarkup(<>{node}</>).replace(/<[^>]+>/g, "").trim();
const inline = ({ children }: { children?: ReactNode }) => <>{children}</>;
await standIn("@/lib/view", { useView: () => view });
await standIn("@/lib/module-preferences-data", { useNavModules: () => ({ ...ALL_MODULES, members: true }) });
await standIn("@/lib/integrations-data", { useExpiredIntegrations: () => [] });
await standIn("@/lib/incognito", { useIncognitoState: () => ({ enabled: false }) });
await standIn("@/components/ui/dropdown-menu", {
  DropdownMenu: inline,
  DropdownMenuContent: inline,
  DropdownMenuTrigger: ({ children, "aria-current": current }: { children: ReactNode; "aria-current"?: "page" }) => (
    <button aria-current={current}>{children}</button>
  ),
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => {
    clicks[words(children)] = onClick;
    return null;
  },
});
afterAll(() => {
  active = false;
});

const { MobileTabBar } = await import("./tab-bar");

/** The tab marked as the current page, by its label. */
function current(open: string): string[] {
  page = open;
  clicks = {};
  const bar = renderToStaticMarkup(<MobileTabBar />);
  return [...bar.matchAll(/<button[^>]*aria-current="page"[^>]*>(.*?)<\/button>/g)].map(([, tab]) => tab!.replace(/<[^>]+>/g, ""));
}

test("More holds every section without a tab of its own, and each opens its page", () => {
  current("home");
  const reached = Object.entries(clicks).map(([label, click]) => {
    opened.length = 0;
    click();
    return [label, ...opened];
  });
  expect(reached).toEqual([
    ["Agents", "openAgents"],
    ["Service requests", "openRequests"],
    ["Members", "openSettings members"],
    ["Settings", "openSettings"],
  ]);
});

test("the bar says where you are on every page", () => {
  for (const open of ["agents", "requests", "settings"]) expect([open, ...current(open)]).toEqual([open, "More"]);
  expect(current("orders")).toEqual(["Orders"]);
  expect(current("home")).toEqual(["Chat"]);
});
