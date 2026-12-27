import type { Page, WebSocketRoute } from "@playwright/test";
import { getFunctionName, type FunctionArgs, type FunctionReference } from "convex/server";

type Query = FunctionReference<"query">;
type Mutation = FunctionReference<"mutation">;
type Action = FunctionReference<"action">;

/* The messages this looks at, out of Convex's sync protocol
   (convex/src/browser/sync/protocol.ts). */
type FromPage =
  | { type: "ModifyQuerySet"; modifications: { type: "Add" | "Remove"; queryId: number; udfPath: string }[] }
  | { type: "Mutation" | "Action"; requestId: number; udfPath: string; args: unknown[] }
  | { type: "Connect" };
type FromConvex =
  | { type: "Transition"; modifications: { type: string; queryId: number }[] }
  | { type: "Ping" };

/** Stands between the page and the backend, so a test can make a request fail,
 *  hold it, cut the connection, or see what was sent. Call it before
 *  `page.goto`. */
export async function interceptConvex(page: Page) {
  const failing = new Set<string>();
  const holding = new Set<string>();
  const queries = new Map<number, string>();
  const mutations: { name: string; args: unknown }[] = [];
  const sockets = new Set<WebSocketRoute>();
  let held: { name: string; send: () => void }[] = [];

  await page.routeWebSocket(/\/api\/[^/]+\/sync$/, (socket) => {
    const convex = socket.connectToServer();
    sockets.add(socket);

    socket.onMessage((raw) => {
      const message: FromPage = JSON.parse(String(raw));
      if (message.type === "ModifyQuerySet") {
        for (const { type, queryId, udfPath } of message.modifications) {
          if (type === "Add") queries.set(queryId, udfPath);
        }
      }
      if (message.type !== "Mutation" && message.type !== "Action") return convex.send(raw);

      const { requestId, udfPath: name, args } = message;
      mutations.push({ name, args: args[0] });
      const refusal = { type: "MutationResponse", requestId, success: false, result: "Server Error", logLines: [] };
      const send = () => (failing.has(name) ? socket.send(JSON.stringify(refusal)) : convex.send(raw));
      if (holding.has(name)) held.push({ name, send });
      else send();
    });

    convex.onMessage((raw) => {
      const message: FromConvex = JSON.parse(String(raw));
      if (message.type !== "Transition") return socket.send(raw);
      const modifications = message.modifications.map((change) =>
        change.type === "QueryUpdated" && failing.has(queries.get(change.queryId) ?? "")
          ? { type: "QueryFailed", queryId: change.queryId, errorMessage: "Server Error", logLines: [], journal: null }
          : change,
      );
      socket.send(JSON.stringify({ ...message, modifications }));
    });
  });

  return {
    fail: (request: Query | Mutation) => void failing.add(getFunctionName(request)),
    heal: (request: Query | Mutation) => void failing.delete(getFunctionName(request)),
    /** Keeps a mutation or an action from reaching the backend until `release`. */
    hold: (request: Mutation | Action) => void holding.add(getFunctionName(request)),
    release(request: Mutation | Action) {
      const name = getFunctionName(request);
      holding.delete(name);
      const ready = held.filter((request) => request.name === name);
      held = held.filter((request) => request.name !== name);
      for (const { send } of ready) send();
    },
    /** Cuts the connection. The app makes a new one by itself. */
    async disconnect() {
      const open = [...sockets];
      sockets.clear();
      await Promise.all(open.map((socket) => socket.close({ code: 4000, reason: "Cut by the test" })));
    },
    /** What the page asked for, in order, including what's held or failed. */
    sent: <M extends Mutation>(mutation: M) =>
      mutations
        .filter(({ name }) => name === getFunctionName(mutation))
        .map(({ args }) => args as FunctionArgs<M>),
  };
}
