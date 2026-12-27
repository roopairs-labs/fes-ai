// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

/* Which of a person's installed skills the message box offers to tag. The
   hook runs for real against a stand-in Convex client. */

const install = (name: string, state: { enabled: boolean; available?: boolean }) => ({
  installId: name,
  name,
  verified: false,
  logoUrl: null,
  installedAt: 1,
  ...state,
});
const ROWS: Record<string, unknown> = {
  "membership/access:me": {
    signedIn: true,
    mode: "invite_only",
    member: { workspaceId: "w1", workspaceName: "Acme", role: "member", email: "casey@acme.test" },
    pendingRequest: null,
  },
  "skillStore:listInstalled": [
    install("Refrigerant charts", { enabled: true, available: true }),
    install("Waits for review", { enabled: true, available: false }),
    install("Paused", { enabled: false, available: true }),
    install("From a server that doesn't say", { enabled: true }),
  ],
};

let active = false;
const answer = (query: unknown, args: unknown) =>
  args === "skip" ? undefined : ROWS[getFunctionName(query as never)];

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

const { useMentionableSkills } = await import("./skills-data");

beforeAll(() => void (active = true));
afterAll(() => void (active = false));

test("the message box offers skills that are on and that chats can load", () => {
  let offered: string[] = [];
  const Probe = (): ReactNode => {
    offered = useMentionableSkills().map(({ name }) => name);
    return null;
  };
  renderToStaticMarkup(<Probe />);
  expect(offered).toEqual(["Refrigerant charts", "From a server that doesn't say"]);
});
