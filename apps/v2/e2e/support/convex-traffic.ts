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
  | { type: "ActionResponse" | "MutationResponse"; requestId: number }
  | { type: "Ping" };

/** Stands between the page and the backend, so a test can make a request fail,
 *  hold it, cut the connection, or see what was sent. Call it before
 *  `page.goto`. */
export async function interceptConvex(page: Page) {
  const failing = new Set<string>();
  const holding = new Set<string>();
  const queries = new Map<number, string>();
  const actions = new Map<number, string>();
  const mutations: { name: string; args: unknown; requestId: number; answered?: boolean }[] = [];
  const sockets = new Set<WebSocketRoute>();
  let held: { name: string; send: () => void }[] = [];

  function sendOrHold(name: string, send: () => void) {
    if (holding.has(name)) held.push({ name, send });
    else send();
  }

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
      if (message.type === "Action") actions.set(message.requestId, message.udfPath);
      if (message.type !== "Mutation") return convex.send(raw);

      const { requestId, udfPath: name, args } = message;
      mutations.push({ name, args: args[0], requestId });
      const refusal = { type: "MutationResponse", requestId, success: false, result: "Server Error", logLines: [] };
      sendOrHold(name, () => (failing.has(name) ? socket.send(JSON.stringify(refusal)) : convex.send(raw)));
    });

    convex.onMessage((raw) => {
      const message: FromConvex = JSON.parse(String(raw));
      if (message.type === "MutationResponse") {
        for (const sent of mutations) if (sent.requestId === message.requestId) sent.answered = true;
      }
      if (message.type === "ActionResponse")
        return sendOrHold(actions.get(message.requestId) ?? "", () => socket.send(raw));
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
    /** Keeps a mutation from reaching the backend, or an action's answer from
     *  reaching the page, until `release`. */
    hold: (request: Mutation | Action) => void holding.add(getFunctionName(request)),
    isHeld: (request: Mutation | Action) => held.some(({ name }) => name === getFunctionName(request)),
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
    /** The backend has done it, or refused to. */
    isAnswered: (mutation: Mutation) =>
      mutations.some(({ name, answered }) => answered && name === getFunctionName(mutation)),
    /** What the page asked for, in order, including what's held or failed. */
    sent: <M extends Mutation>(mutation: M) =>
      mutations
        .filter(({ name }) => name === getFunctionName(mutation))
        .map(({ args }) => args as FunctionArgs<M>),
  };
}
