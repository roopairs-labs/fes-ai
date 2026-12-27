/* Stand-in for convex/react: the real hooks and providers, with the client
   swapped for one that answers from fixtures (fx/registry.ts). Nothing
   connects anywhere. */
import { getFunctionName } from "convex/server";

import { noteCall, resolveAction, resolveMutation, resolveQuery } from "./registry";

export * from "../node_modules/convex/dist/esm/react/index.js";

type AnyRef = Parameters<typeof getFunctionName>[0];

const CONNECT_MS = 40;

export class ConvexReactClient {
  private address: string;
  private ready = false;
  private listeners = new Set<() => void>();

  constructor(address: string) {
    this.address = address;
    if (typeof window !== "undefined") {
      /* Like the socket's first answer: after hydration, never during it. */
      window.setTimeout(() => {
        this.ready = true;
        for (const listener of [...this.listeners]) listener();
      }, CONNECT_MS);
    }
  }

  get url() {
    return this.address;
  }

  get logger() {
    return {
      logVerbose: () => undefined,
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
  }

  setAuth(
    _fetchToken: unknown,
    onChange?: (isAuthenticated: boolean) => void,
  ) {
    if (typeof window === "undefined") return;
    window.setTimeout(() => onChange?.(true), CONNECT_MS);
  }

  clearAuth() {}

  watchQuery(query: AnyRef, args?: Record<string, unknown>) {
    const name = getFunctionName(query);
    return {
      onUpdate: (callback: () => void) => {
        this.listeners.add(callback);
        return () => {
          this.listeners.delete(callback);
        };
      },
      localQueryResult: () => {
        if (!this.ready) return undefined;
        return resolveQuery(name, args ?? {});
      },
      localQueryLogs: () => undefined,
      journal: () => undefined,
    };
  }

  prewarmQuery() {}

  async query(query: AnyRef, args?: Record<string, unknown>) {
    return resolveQuery(getFunctionName(query), args ?? {});
  }

  async mutation(mutation: AnyRef, args?: Record<string, unknown>) {
    const name = getFunctionName(mutation);
    noteCall("mutation", name, args);
    return resolveMutation(name, args ?? {});
  }

  async action(action: AnyRef, args?: Record<string, unknown>) {
    const name = getFunctionName(action);
    noteCall("action", name, args);
    return resolveAction(name, args ?? {});
  }

  connectionState() {
    return {
      hasInflightRequests: false,
      isWebSocketConnected: true,
      timeOfOldestInflightRequest: null,
      hasEverConnected: true,
      connectionCount: 1,
      connectionRetries: 0,
      inflightMutations: 0,
      inflightActions: 0,
    };
  }

  subscribeToConnectionState() {
    return () => undefined;
  }

  async close() {}
}
