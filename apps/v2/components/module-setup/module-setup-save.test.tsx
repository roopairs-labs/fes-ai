// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import { act, type ReactNode } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import { ALL_MODULES, NO_MODULES, type ModulePrefs } from "@/lib/module-preferences";
import { WorkspaceModulesContext } from "@/lib/workspace-modules";

/* What the home chat's menu setup saves. A tool a workspace admin has turned
   off isn't offered, so leaving it out is nobody's choice: it has to be in the
   menu once the admin turns it on again. */

let active = true;
let saved: unknown[] = [];

/** Swaps some of a module's exports while this file runs, then hands back the real ones. */
async function standIn(path: string, stubs: Record<string, (...args: never[]) => unknown>) {
  const real: Record<string, (...args: never[]) => unknown> = { ...(await import(path)) };
  const swapped = Object.entries(stubs).map(([name, stub]) => [
    name,
    (...args: never[]) => (active ? stub(...args) : real[name](...args)),
  ]);
  mock.module(path, () => ({ ...real, ...Object.fromEntries(swapped) }));
}
await standIn("@clerk/nextjs", { useAuth: () => ({ userId: "user-a" }) });
await standIn("@/lib/module-preferences-data", {
  useModulePrefsState: () => ({ kind: "unconfigured", workspaceId: "team-a" }),
  useSaveModulePrefs: () => async (change: unknown) => void saved.push(change),
});
await standIn("@/lib/module-setup-dismissal", { useModuleSetupDismissed: () => [false, () => {}] });
/* Things slide in and out here, which needs a real page. */
await standIn("motion/react", { AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</> });
afterAll(() => {
  active = false;
});

const { ModuleSetupOffer } = await import("./module-setup-offer");

type PageElement = { nodeName: string; textContent: string; childNodes: PageElement[]; focus?: () => void };

function button(within: PageElement, label: string): PageElement | undefined {
  if (within.nodeName === "BUTTON" && within.textContent.includes(label)) return within;
  return within.childNodes.map((child) => button(child, label)).find((found) => found !== undefined);
}

/** What React runs when it's pressed. */
function onPress(element: PageElement | undefined): (() => void) | undefined {
  const props = Object.entries(element ?? {}).find(([key]) => key.startsWith("__reactProps$"))?.[1];
  return (props as { onClick?: () => void } | undefined)?.onClick;
}

/** Sets up the menu with the tools they may use, and returns what was saved. */
async function setUp(allowed: ModulePrefs, picks: string[], save: string) {
  saved = [];
  let screen: PageElement | undefined;
  const access = { kind: "ready" as const, userId: "user-a", workspaceId: "team-a", role: "member" as const, ...allowed };
  const page = await mountInTest(
    <WorkspaceModulesContext.Provider value={access}>
      <div ref={(element) => void (screen = (element as unknown as PageElement | null) ?? undefined)}>
        <ModuleSetupOffer />
      </div>
    </WorkspaceModulesContext.Provider>,
  );
  // The heading takes the focus when the setup opens, and this page has none.
  (Object.getPrototypeOf(screen) as PageElement).focus ??= () => {};
  for (const label of ["Set up your menu", ...picks, save]) {
    const press = onPress(button(screen!, label));
    expect([label, press]).toEqual([label, expect.any(Function)]);
    await act(async () => press!());
  }
  await page.unmount();
  return saved;
}

test("a tool that was off during setup is in the menu once it's on again", async () => {
  for (const module of ["agents", "integrations", "requests"] as const) {
    const change = await setUp({ ...ALL_MODULES, [module]: false }, ["Orders"], "Show Orders");
    expect(change).toEqual([{ kind: "setup", ...NO_MODULES, orders: true, [module]: true }]);
  }
});

test("a tool they were offered and left out stays out", async () => {
  expect(await setUp(ALL_MODULES, ["Agents", "Orders"], "Show Agents and Orders")).toEqual([
    { kind: "setup", ...NO_MODULES, agents: true, orders: true },
  ]);
  expect(await setUp(ALL_MODULES, [], "Keep it chat only")).toEqual([{ kind: "setup", ...NO_MODULES }]);
});
