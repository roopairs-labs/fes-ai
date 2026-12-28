// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

import { WorkspaceModulesContext, type WorkspaceModules } from "./workspace-modules";

import type { ChatMessage } from "./messages";

/* The tags an edited message is saved with. The hook runs for real against a
   stand-in Convex client. */

const server = (name: string) => ({
  id: `${name}-row`,
  name,
  url: "https://apps.test/mcp",
  enabled: true,
  fromStore: false,
  authMode: "headers",
  headers: [{ key: "Authorization", hasValue: true }],
  oauthConnected: false,
  needsReauth: false,
  updatedAt: 1,
});
const skill = (name: string) => ({
  installId: `${name}-row`,
  name,
  verified: false,
  logoUrl: null,
  installedAt: 1,
  enabled: true,
});
const LOADED: Record<string, unknown> = {
  "membership/access:me": {
    signedIn: true,
    mode: "invite_only",
    member: { workspaceId: "w1", workspaceName: "Acme", role: "member", email: "casey@acme.test" },
    pendingRequest: null,
  },
  "mcpServers:listServers": [server("Tracker"), server("Payroll")],
  "connectors/overview:overview": {
    configured: false,
    signedIn: true,
    curated: [],
    connections: [],
    revocations: [],
    hiddenRevocations: { hiddenPending: 0, hiddenPendingCapped: false, hiddenSettled: 0, hiddenSettledCapped: false },
  },
  "integrationStore:listInstalled": [],
  "skillStore:listInstalled": [skill("Tables"), skill("Letters")],
};

let active = true;
let rows = LOADED;
const answer = (query: unknown, args: unknown) =>
  args === "skip" ? undefined : rows[getFunctionName(query as never)];

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: true } : convexReact.useConvexAuth(),
  useQuery: (query: never, args: never) => (active ? answer(query, args) : convexReact.useQuery(query, args)),
  useQueries: (requests: Record<string, { query: never; args: never }>) =>
    active
      ? Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)]))
      : convexReact.useQueries(requests),
}));

const { useEditedTags } = await import("./edited-tags");

beforeEach(() => void (rows = LOADED));
afterAll(() => void (active = false));

const integration = (name: string) => ({ serverId: `${name}-row`, name });
const skillTag = (name: string) => ({ installId: `${name}-row`, name });
const PLAIN: ChatMessage = { id: "m1", role: "user", content: "What is due", createdAt: 1 };
const TAGGED = { ...PLAIN, integrations: [integration("Tracker")], skills: [skillTag("Tables")] } as ChatMessage;

/** What an edit of `message` to `text` sends along. */
function tagsOf(message: ChatMessage, text: string, modules: WorkspaceModules = { kind: "ineligible" }) {
  let tags: ReturnType<ReturnType<typeof useEditedTags>> = {};
  const Probe = (): ReactNode => {
    tags = useEditedTags(message)(text);
    return null;
  };
  renderToStaticMarkup(
    <WorkspaceModulesContext.Provider value={modules}>
      <Probe />
    </WorkspaceModulesContext.Provider>,
  );
  return tags;
}

test("an edit is tagged with what its words name now", () => {
  expect(tagsOf(TAGGED, "@Payroll who is paid, @letters")).toEqual({
    integrations: [integration("Payroll")],
    skills: [skillTag("Letters")],
  });
  expect(tagsOf(PLAIN, "@Payroll who is paid")).toEqual({ integrations: [integration("Payroll")] });
});

test("tags taken out of the words are taken off the message", () => {
  expect(tagsOf(TAGGED, "What is due")).toEqual({ integrations: [], skills: [] });
  expect(tagsOf(TAGGED, "@Tables what is due")).toEqual({ integrations: [], skills: [skillTag("Tables")] });
});

test("words without a tag, before and after, send nothing about tags", () => {
  expect(tagsOf(PLAIN, "What is due on Friday")).toEqual({});
});

test("a list that hasn't loaded leaves its tags alone", () => {
  const text = "@Tracker what is due";
  const apps = { integrations: [integration("Tracker")] };
  for (const late of ["mcpServers:listServers", "connectors/overview:overview", "integrationStore:listInstalled"]) {
    rows = { ...LOADED, [late]: undefined };
    expect([late, tagsOf(TAGGED, text)]).toEqual([late, { skills: [] }]);
  }
  rows = { ...LOADED, "skillStore:listInstalled": undefined };
  expect(tagsOf(TAGGED, text)).toEqual(apps);
  rows = {};
  expect(tagsOf(TAGGED, text)).toEqual({});
});

test("while Integrations is turned off, the saved apps stay", () => {
  const off: WorkspaceModules = {
    kind: "ready",
    userId: "casey",
    workspaceId: "w1",
    role: "member",
    orders: true,
    requests: true,
    agents: true,
    integrations: false,
  };
  expect(tagsOf(TAGGED, "@Tracker what is due", off)).toEqual({ skills: [] });
});
