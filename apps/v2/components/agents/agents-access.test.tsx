// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, expect, mock, test } from "bun:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { STARTER_AGENTS } from "@whirl/backend/convex/agentKit/starters";
import { ALL_MODULES } from "@/lib/module-preferences";
import type { AccessMe } from "@/lib/team-access";
import { TeamAccessContext } from "@/lib/team-context";
import { WorkspaceModulesContext, type WorkspaceModules } from "@/lib/workspace-modules";

/* When a workspace admin turns Agents off for someone, the page says who can
   turn it on, and the menu and the message box lose their agent button.
   Everyone else keeps all three, also people without a seat and anyone whose
   rights aren't known yet. */

let active = true;

/** Swaps some of a module's exports while this file runs, then hands back the real ones. */
async function standIn(path: string, stubs: Record<string, (...args: never[]) => unknown>) {
  const real: Record<string, (...args: never[]) => unknown> = { ...(await import(path)) };
  const swapped = Object.entries(stubs).map(([name, stub]) => [
    name,
    (...args: never[]) => (active ? stub(...args) : real[name](...args)),
  ]);
  mock.module(path, () => ({ ...real, ...Object.fromEntries(swapped) }));
}
let listed = 0;
await standIn("@clerk/nextjs", { useAuth: () => ({ userId: "user-a" }) });
await standIn("convex/react", {
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  /* Nothing has answered yet, so the page offers everything. */
  useQueries: () => ({}),
});
await standIn("@/lib/agents", {
  useAgents: () => {
    listed += 1;
    return { starters: [...STARTER_AGENTS], mine: [] };
  },
});
await standIn("@/lib/view", { useView: () => ({ openHome() {}, openAgents() {} }) });
/* They never picked what their menu shows. */
await standIn("@/lib/use-optional-query", { useOptionalQuery: () => null });
afterAll(() => {
  active = false;
});

const { AgentPicker } = await import("./agent-picker");
const { AgentsView } = await import("./agents-view");
const { useNavModules } = await import("@/lib/module-preferences-data");

const grant = { kind: "ready" as const, userId: "user-a", workspaceId: "team-a", role: "member" as const, ...ALL_MODULES };
const off = { ...grant, agents: false };
const stillOn: [string, WorkspaceModules][] = [
  ["turned on", grant],
  ["not known yet", { kind: "loading" }],
  ["failed to load", { kind: "unavailable" }],
  ["no seat", { kind: "ineligible" }],
];

function render(path: string, access: WorkspaceModules, children: ReactNode) {
  return renderToStaticMarkup(
    <PathnameContext.Provider value={path}>
      <WorkspaceModulesContext.Provider value={access}>{children}</WorkspaceModulesContext.Provider>
    </PathnameContext.Provider>,
  );
}

test("turned off, the Agents page says who can turn it on and asks for no agents", () => {
  listed = 0;
  const page = render("/agents", off, <AgentsView />);
  expect(page).toContain("Ask your workspace admin for access to Agents.");
  expect(page).not.toContain("New agent");
  expect(page).not.toContain("Starter agents");
  expect(listed).toBe(0);
});

test("turned off, the message box has no agent button", () => {
  const picker = (access: WorkspaceModules) => render("/", access, <AgentPicker value={null} onChange={() => {}} />);
  expect(picker(off)).toBe("");
  for (const [name, access] of stillOn) expect([name, picker(access)]).toEqual([name, expect.stringContaining("Choose an agent")]);
});

test("everyone else has the whole page, and it stays up while it slides away", () => {
  for (const [name, access] of stillOn) {
    for (const path of ["/agents", "/"]) {
      const page = render(path, access, <AgentsView />);
      expect([name, path, page]).toEqual([name, path, expect.stringContaining("Equipment Help")]);
      expect(page).toContain("New agent");
    }
  }
});

test("turned off, it leaves the menu, and it doesn't blink out of it while rights load", () => {
  const seat = { workspaceId: "team-a", workspaceName: "Acme", role: "member" as const, email: "alice@acme.test" };
  const access: AccessMe = { signedIn: true, mode: "invite_only", platformAdmin: false, member: seat, pendingRequest: null };
  const menu = (rights: WorkspaceModules) => {
    let shown: ReturnType<typeof useNavModules> | undefined;
    const Probe = () => {
      shown = useNavModules();
      return null;
    };
    render("/", rights, <TeamAccessContext.Provider value={access}><Probe /></TeamAccessContext.Provider>);
    return shown;
  };
  expect(menu(off)).toEqual({ agents: false, orders: true, requests: true, team: true });
  expect(menu({ kind: "loading" })).toEqual({ agents: true, orders: false, requests: false, team: true });
  expect(menu(grant)).toEqual({ ...ALL_MODULES, team: true });
});
