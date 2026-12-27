// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

import type { AccessMe } from "@/lib/team-access";

/* The shell's gate against a fake Convex client: every query the tree asks
   for is recorded, with "skip" kept apart from a real request. */

let me: AccessMe | undefined;
const issued: string[] = [];
const record = (query: unknown, args: unknown) => {
  if (args !== "skip") issued.push(getFunctionName(query as never));
};

const realConvexReact = await import("convex/react");
const realClerk = await import("@clerk/nextjs");

mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  useConvexConnectionState: () => ({ isWebSocketConnected: true, hasEverConnected: true, connectionCount: 1 }),
  useConvex: () => ({}),
  useMutation: () => async () => undefined,
  useQuery: (query: unknown, args: unknown = {}) => {
    record(query, args);
    return undefined;
  },
  usePaginatedQuery: (query: unknown, args: unknown) => {
    record(query, args);
    return { results: [], status: "LoadingFirstPage", isLoading: true, loadMore: () => {} };
  },
  useQueries: (requests: Record<string, { query: unknown; args: unknown }>) => {
    const out: Record<string, unknown> = {};
    for (const [key, request] of Object.entries(requests)) {
      record(request.query, request.args);
      out[key] = key === "me" ? me : undefined;
    }
    return out;
  },
}));
mock.module("@clerk/nextjs", () => ({
  ...realClerk,
  useClerk: () => ({ signOut: async () => {} }),
  useUser: () => ({ user: null }),
  useAuth: () => ({ isSignedIn: true, userId: "u1" }),
}));
mock.module("@/components/auth/auth-modal", () => ({ AuthModal: () => null }));

const { ShellGate } = await import("./shell-gate");
const { useThreads } = await import("@/lib/threads");

function ThreadConsumer() {
  const threads = useThreads(true);
  return <div>SHELL {threads?.length ?? "loading"}</div>;
}

const render = () => {
  issued.length = 0;
  return renderToStaticMarkup(
    <ShellGate pathname="/">
      <ThreadConsumer />
    </ShellGate>,
  );
};

const threadQueries = () => issued.filter((name) => /^(threads|messages):/.test(name));

describe("the shell gate", () => {
  test("a signed-in user with no seat gets the request-access screen and zero thread queries", () => {
    me = { signedIn: true, mode: "invite_only", member: null, pendingRequest: null };
    const html = render();
    expect(html).not.toContain("SHELL");
    expect(html).toContain("<form");
    expect(threadQueries()).toEqual([]);
  });

  test("still loading `me`: nothing behind the gate subscribes", () => {
    me = undefined;
    const html = render();
    expect(html).not.toContain("SHELL");
    expect(threadQueries()).toEqual([]);
  });

  test("a member gets the shell, and only then the thread listing subscribes", () => {
    me = {
      signedIn: true,
      mode: "invite_only",
      member: { workspaceId: "w1", workspaceName: "Acme", role: "owner", email: "a@acme.test" },
      pendingRequest: null,
    };
    const html = render();
    expect(html).toContain("SHELL");
    expect(threadQueries()).toContain("threads:listPage");
  });
});
