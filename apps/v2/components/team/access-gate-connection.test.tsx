// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { act } from "react";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";

import type { AccessMe } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { useTeamMember } from "@/lib/team-context";
import { mountInTest } from "./mount-in-test";

/* The gate on Convex's own useQueries, for what that keeps when the connection
   is replaced. Only the connection and who is signed in are stood in for, and
   only while this file's tests run. */

let active = false;
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () => (active ? { isLoading: false, isAuthenticated: true } : convex.useConvexAuth()),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { isLoaded: true, isSignedIn: true, userId: "u1" } : clerk.useAuth()),
}));

const { AccessGate } = await import("./access-gate-connected");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

/** A connection to our server, which says who this is once the test does. */
function connection() {
  let me: AccessMe | undefined;
  const waiting = new Set<() => void>();
  return {
    watchQuery: (query: typeof teamApi.me) => ({
      localQueryResult: () => (getFunctionName(query) === getFunctionName(teamApi.me) ? me : undefined),
      journal: () => undefined,
      onUpdate(tell: () => void) {
        waiting.add(tell);
        return () => void waiting.delete(tell);
      },
    }),
    memberOf: (workspaceName: string) =>
      act(async () => {
        const member = { workspaceId: "w1", workspaceName, role: "member" as const, email: "dana@acme.test" };
        me = { signedIn: true, mode: "invite_only", member, pendingRequest: null };
        for (const tell of waiting) tell();
      }),
  };
}

const App = () => <p>{useTeamMember()?.workspaceName}</p>;
const appOn = (client: ReturnType<typeof connection>) => (
  <convex.ConvexProvider client={client as unknown as ConvexReactClient}>
    <AccessGate pathname="/">
      <App />
    </AccessGate>
  </convex.ConvexProvider>
);

test("a new connection opens the app on its own answer", async () => {
  const first = connection();
  const page = await mountInTest(appOn(first));
  expect(page.text()).toBe("");
  await first.memberOf("Acme Kitchens");
  expect(page.text()).toBe("Acme Kitchens");

  const second = connection();
  await page.render(appOn(second));
  expect(page.text()).toBe("");
  await second.memberOf("Borough Bakery");
  expect(page.text()).toBe("Borough Bakery");
  await page.unmount();
});
