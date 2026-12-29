// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { mountInTest } from "@/components/team/mount-in-test";
import type { AgentInput } from "@/lib/agents";
import { ownServerItem } from "@/lib/integration-list";
import type { McpServer } from "@/lib/mcp-servers";
import { ALL_MODULES } from "@/lib/module-preferences";
import { WorkspaceModulesContext, type WorkspaceModules } from "@/lib/workspace-modules";

/* When a workspace admin turns Integrations off for someone, the page says who
   can turn it on and keeps only a way to disconnect, and a suggested app, the
   agent form and the @ menu stop offering apps. Everyone else keeps it all,
   also people without a seat, signed-out visitors and anyone whose rights
   aren't known yet. */

let active = true;
let signedIn = true;
/** What the menus on the last screen offer, and what each button does. */
let offered: string[] = [];
const presses = new Map<string, () => void>();

/** Swaps some of a module's exports while this file runs, then hands back the real ones. */
async function standIn(path: string, stubs: Record<string, (...args: never[]) => unknown>) {
  const real: Record<string, (...args: never[]) => unknown> = { ...(await import(path)) };
  const swapped = Object.entries(stubs).map(([name, stub]) => [
    name,
    (...args: never[]) => (active ? stub(...args) : real[name](...args)),
  ]);
  mock.module(path, () => ({ ...real, ...Object.fromEntries(swapped) }));
}

const ownServer = {
  id: "server-own", name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true, fromStore: false,
  authMode: "headers", headers: [{ key: "X-Key", hasValue: true }], oauthConnected: false, needsReauth: false, updatedAt: 1,
} as unknown as McpServer;
const installed = {
  serverId: "server-parts", name: "Parts Lookup", description: "Find a part.", verified: false, logoUrl: null,
  authMode: "none", enabled: true, oauthConnected: false, composioConnect: false, composioConnected: false, needsReauth: false,
};
const listing = (id: string, name: string, serverId: string | null) => ({
  id, name, description: `${name} for kitchens.`, author: "FES", verified: false, logoUrl: null, bannerUrl: null,
  authMode: "none", authFields: [], tools: [], composioConnect: false, installedServerId: serverId, installedConnected: serverId !== null,
});
const NONE_HIDDEN = { hiddenPending: 0, hiddenPendingCapped: false, hiddenSettled: 0, hiddenSettledCapped: false };
const ANSWERS: Record<string, unknown> = {
  "mcpServers:listServers": [ownServer, { ...ownServer, id: "server-parts", name: "Parts Lookup", fromStore: true }],
  "integrationStore:listInstalled": [installed],
  "integrationStore:listStore": [listing("listing-parts", "Parts Lookup", "server-parts"), listing("listing-route", "Route Planner", null)],
  "integrationStore:listSuggested": [listing("listing-route", "Route Planner", null)],
  "connectors/overview:overview": {
    configured: true, signedIn: true, curated: [],
    connections: [
      { serverId: "server-gmail", toolkit: "gmail", name: "Gmail", status: "needs_reconnect", error: null, connectedAt: 1, account: null, canRevoke: true },
    ],
    revocations: [{ cleanupId: "cleanup-1", toolkit: "dropbox", name: "Dropbox", state: "failed", at: 1 }],
    hiddenRevocations: { ...NONE_HIDDEN, hiddenPending: 3 },
  },
};
await standIn("convex/react", {
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: signedIn }),
  useQuery: (query: never, args: never) => (args === "skip" ? undefined : ANSWERS[getFunctionName(query)]),
  useQueries: () => ({}),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore() {} }),
  useMutation: () => async () => null,
  useAction: () => async () => null,
});
await standIn("@clerk/nextjs", { useUser: () => ({ isLoaded: true, user: signedIn ? { id: "user-a" } : null }) });
await standIn("@/components/auth/auth-modal", { AuthModal: () => null });
/* Autumn's hooks bring a React of their own, which can't run in a test. */
await standIn("@/lib/model-access", {
  useModelAccess: () => ({ isPaid: true, locks: { connectedApps: false, customServers: false } }),
});
await standIn("@/lib/use-member-query", { useMemberQuery: (query: never) => ANSWERS[getFunctionName(query)] });
await standIn("@/lib/view", { useView: () => ({ integrationsOpen: true, openHome() {}, openPricing() {} }) });
const inline = ({ children }: { children?: ReactNode }) => <>{children}</>;
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
await standIn("@/components/ui/dropdown-menu", {
  DropdownMenu: inline,
  DropdownMenuContent: inline,
  DropdownMenuTrigger: inline,
  DropdownMenuRadioGroup: inline,
  DropdownMenuRadioItem: inline,
  DropdownMenuItem: ({ children }: { children: ReactNode }) => {
    offered.push(words(renderToStaticMarkup(<>{children}</>)));
    return null;
  },
});
await standIn("@/components/confirm-dialog", {
  ConfirmDialog: ({ message }: { message: string }) => <p>{message}</p>,
});
await standIn("@/components/agents/toggle-chips", {
  ToggleChips: ({ "aria-label": label, options }: { "aria-label": string; options: { label: string }[] }) => (
    <p>{[label, ...options.map((option) => option.label)].join(" ")}</p>
  ),
});
const ui = { ...(await import("@/components/ui/button")) };
await standIn("@/components/ui/button", {
  Button: (props: ComponentProps<typeof ui.Button>) => {
    presses.set(String(props.children), props.onClick as () => void);
    return <ui.Button {...props} />;
  },
});
/* The form paints a remembered skill list on the next frame. No frames here. */
const frames = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
Object.assign(frames, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
beforeEach(() => {
  signedIn = true;
  offered = [];
  presses.clear();
});
afterAll(() => {
  active = false;
  delete frames.requestAnimationFrame;
  delete frames.cancelAnimationFrame;
});

const { IntegrationsView } = await import("./integrations-view");
const { IntegrationSuggestionCard } = await import("./integration-suggestion-card");
const { PageDialogs } = await import("./page-dialogs");
const { AgentForm, EMPTY_AGENT } = await import("@/components/agents/agent-form");
const { useMentionableIntegrations } = await import("@/lib/integrations");

const grant = { kind: "ready" as const, userId: "user-a", workspaceId: "team-a", role: "member" as const, ...ALL_MODULES };
const off = { ...grant, integrations: false };
const stillOn: [string, WorkspaceModules][] = [
  ["turned on", grant],
  ["not known yet", { kind: "loading" }],
  ["failed to load", { kind: "unavailable" }],
  ["no seat", { kind: "ineligible" }],
];

const at = (path: string, access: WorkspaceModules, children: ReactNode) => (
  <PathnameContext.Provider value={path}>
    <WorkspaceModulesContext.Provider value={access}>{children}</WorkspaceModulesContext.Provider>
  </PathnameContext.Provider>
);
const show = (path: string, access: WorkspaceModules, children: ReactNode) =>
  words(renderToStaticMarkup(at(path, access, children)));

test("turned off, the page says who can turn it on and offers only to disconnect what's there", () => {
  const page = show("/integrations", off, <IntegrationsView />);
  expect(page).toContain("Ask your workspace admin for access to Integrations.");
  expect(page).toContain("Still connected Chats don't use these while Integrations is off.");
  for (const name of ["Gmail", "Parts Lookup", "Work Orders"]) expect(page).toContain(name);
  expect(page).toContain("Recently disconnected Dropbox");
  expect(page).toContain("+3 more still being removed.");
  for (const gone of ["Route Planner", "Advanced", "Reconnect", "Categories", "All toolkits"]) expect(page).not.toContain(gone);
  expect(offered).toEqual(["Disconnect", "Disconnect and revoke access", "Disconnect", "Disconnect"]);
});

test("turned off with nothing connected, the page only says who can turn it on", () => {
  const { connections, ...rest } = ANSWERS["connectors/overview:overview"] as { connections: unknown[]; revocations: unknown[] };
  const before = { ...ANSWERS };
  Object.assign(ANSWERS, {
    "mcpServers:listServers": [], "integrationStore:listInstalled": [],
    "connectors/overview:overview": { ...rest, connections: [], revocations: [], hiddenRevocations: NONE_HIDDEN },
  });
  expect(connections).toHaveLength(1);
  expect(show("/integrations", off, <IntegrationsView />)).toBe("Integrations Ask your workspace admin for access to Integrations.");
  Object.assign(ANSWERS, before);
});

test("everyone else has the whole page, also behind the chat", () => {
  for (const [name, access] of stillOn) {
    for (const path of ["/integrations", "/"]) {
      const page = show(path, access, <IntegrationsView />);
      expect([name, path, page]).toEqual([name, path, expect.stringContaining("Route Planner")]);
      expect(page).toContain("Advanced");
      expect(page).not.toContain("Still connected");
    }
  }
});

test("a signed-out visitor still gets the page", () => {
  signedIn = false;
  const page = show("/integrations", { kind: "ineligible" }, <IntegrationsView />);
  expect(page).toContain("Route Planner");
  expect(page).toContain("Connect the apps you already use");
});

test("before disconnecting, it says they can't connect the app again until it's back on", () => {
  const message = (access: WorkspaceModules) =>
    show("/integrations", access, (
      <PageDialogs dialog={{ kind: "disconnect", item: ownServerItem(ownServer), revoke: false }} listing={null} onClose={() => {}} />
    ));
  expect(message(off)).toContain("You can't connect it again while Integrations is off.");
  expect(message(grant)).not.toContain("while Integrations is off");
});

test("turned off, an app suggested in a chat stays as text, with nothing to press", () => {
  const phase = {
    kind: "integration_suggestions", query: "routes", items: [{ integrationId: "listing-route", name: "Route Planner" }],
  } as unknown as ComponentProps<typeof IntegrationSuggestionCard>["phase"];
  const card = (access: WorkspaceModules) =>
    renderToStaticMarkup(at("/thread/abc", access, <IntegrationSuggestionCard phase={phase} animate={false} />));
  expect(words(card(off))).toBe("Route Planner Route Planner for kitchens.");
  expect(card(off)).not.toMatch(/<button(?![^>]*\sdisabled)/);
  for (const [name, access] of stillOn) expect([name, words(card(access))]).toEqual([name, expect.stringMatching(/ Install$/)]);
});

test("turned off, @ and + offer no apps", () => {
  const mentions = (access: WorkspaceModules) => {
    const Probe = () => <>{useMentionableIntegrations(false).map(({ name }) => name).join()}</>;
    return show("/", access, <Probe />);
  };
  expect(mentions(off)).toBe("");
  for (const [name, access] of stillOn) expect([name, mentions(access)]).toEqual([name, "Work Orders,Parts Lookup"]);
});

test("turned off, the agent form leaves out the apps, and saving keeps the ones the agent has", async () => {
  const saved: AgentInput[] = [];
  const open = (access: WorkspaceModules) =>
    mountInTest(at("/agents", access, (
      <AgentForm
        initial={{ ...EMPTY_AGENT, name: "Night Crew", instructions: "Help the closing team.", tools: { builtin: [], integrations: ["Work Orders"] } }}
        submitLabel="Save"
        onSave={async (input) => void saved.push(input)}
        onCancel={() => {}}
      />
    )));
  const form = await open(off);
  expect(form.text()).toContain("What it can use");
  expect(form.text()).not.toContain("Connected integrations");
  expect(form.text()).not.toContain("Work Orders");
  await act(async () => presses.get("Save")?.());
  expect(saved.map((agent) => agent.tools.integrations)).toEqual([["Work Orders"]]);
  await form.unmount();

  const usual = await open(grant);
  expect(usual.text()).toContain("Connected integrations");
  expect(usual.text()).toContain("Work Orders");
  await usual.unmount();
});
