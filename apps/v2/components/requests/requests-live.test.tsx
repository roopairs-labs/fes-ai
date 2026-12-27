// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, mock, test } from "bun:test";
import { createRequire } from "node:module";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";

import { WorkspaceModulesContext } from "@/lib/workspace-modules";

/* Some test files replace convex/react's hooks for the rest of the run, in
   the ES module itself. The CommonJS build keeps the real ones. */
const convexReact: typeof import("convex/react") = createRequire(import.meta.url)("convex/react");
mock.module("convex/react", () => convexReact);
const { RequestsView } = await import("./requests-view");

const LIST = getFunctionName(api.serviceRequests.requests.listPage);
const ME = getFunctionName(api.membership.access.me);

type Answer = { type: "QueryUpdated"; value: unknown } | { type: "QueryFailed"; errorMessage: string };
const updated = (value: unknown): Answer => ({ type: "QueryUpdated", value });
const failed: Answer = { type: "QueryFailed", errorMessage: "Server Error" };

/** The server's end of Convex's sync socket (convex/src/browser/sync/protocol.ts). */
class FakeServer {
  static current: FakeServer;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  readonly queries = new Map<number, string>();
  readonly uncaught: unknown[] = [];
  private version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
  private querySet = 0;

  constructor() {
    FakeServer.current = this;
  }

  send(raw: string) {
    const message = JSON.parse(raw);
    if (message.type !== "ModifyQuerySet") return;
    this.querySet = message.newVersion;
    for (const { type, queryId, udfPath } of message.modifications) {
      if (type === "Add") this.queries.set(queryId, udfPath);
      else this.queries.delete(queryId);
    }
  }

  close() {
    this.onclose?.({ code: 1000 });
  }

  /** Answers every open query named here in one message. As in a browser, an
   *  error the client throws while reading it goes uncaught. */
  push(answers: Record<string, Answer>) {
    const startVersion = this.version;
    const endVersion = { ...startVersion, querySet: this.querySet };
    this.version = endVersion;
    const modifications = [...this.queries]
      .filter(([, path]) => path in answers)
      .map(([queryId, path]) => ({ queryId, logLines: [], journal: null, ...answers[path] }));
    try {
      this.onmessage?.({ data: JSON.stringify({ type: "Transition", startVersion, endVersion, modifications }) });
    } catch (error) {
      this.uncaught.push(error);
    }
  }
}

/* Nothing mounts in this test runner, so no effect subscribes. This client
   subscribes to every query a render asks for, as mounting the page would. */
function subscribeOnRender(client: ConvexReactClient) {
  return new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      if (key !== "watchQuery" && key !== "watchPaginatedQuery") return value.bind(target);
      return (...args: unknown[]) => {
        const watch = value.apply(target, args);
        watch.onUpdate(() => {});
        return watch;
      };
    },
  });
}

test("a list page that fails shows as failed and holds back no other update in its message", async () => {
  const client = new convexReact.ConvexReactClient("https://requests-test.convex.cloud", {
    webSocketConstructor: FakeServer as unknown as typeof WebSocket,
    logger: false,
  });
  const me = client.watchQuery(api.membership.access.me, {});
  let updates = 0;
  me.onUpdate(() => {
    updates++;
  });
  /* The same paging id every time, so a later render reads the answers to the
     queries the first one opened. */
  const render = () => {
    convexReact.resetPaginationId();
    return renderToStaticMarkup(
      <convexReact.ConvexProvider client={subscribeOnRender(client)}>
        <PathnameContext.Provider value="/requests">
          <WorkspaceModulesContext.Provider
            value={{ kind: "ready", userId: "u1", workspaceId: "w1", role: "member", orders: false, requests: true }}
          >
            <RequestsView />
          </WorkspaceModulesContext.Provider>
        </PathnameContext.Provider>
      </convexReact.ConvexProvider>,
    );
  };
  render();
  const server = FakeServer.current;
  server.onopen?.();
  expect([...server.queries.values()]).toContain(LIST);

  const named = (workspaceName: string): Answer => {
    const answer: FunctionReturnType<typeof api.membership.access.me> = {
      signedIn: true,
      mode: "invite_only",
      platformAdmin: false,
      member: { workspaceId: "w1" as Id<"workspaces">, workspaceName, role: "member", email: "a@acme.test" },
      pendingRequest: null,
      email: "a@acme.test",
      invites: [],
    };
    return updated(answer);
  };
  server.push({ [ME]: named("Acme"), [LIST]: updated({ page: [], isDone: true, continueCursor: "end" }) });
  expect(updates).toBe(1);

  server.push({ [ME]: named("Acme Kitchens"), [LIST]: failed });
  expect(server.uncaught).toEqual([]);
  expect(updates).toBe(2);
  expect(me.localQueryResult()?.member?.workspaceName).toBe("Acme Kitchens");
  expect(render).toThrow("Server Error");
  await client.close();
});
