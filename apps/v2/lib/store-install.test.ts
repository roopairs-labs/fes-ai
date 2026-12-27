// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { StoreIntegration } from "./integrations-data";
import { ensureInstalled } from "./store-install";

/* What "Install" and "Finish connecting" ask the backend for. */

function listing(over: Partial<StoreIntegration>): StoreIntegration {
  return {
    id: "listing" as StoreIntegration["id"],
    name: "Hacker News",
    category: null,
    verified: false,
    logoUrl: null,
    bannerUrl: null,
    authMode: "none",
    authFields: [],
    toolCount: 1,
    composioConnect: false,
    installedServerId: null,
    installedConnected: false,
    ...over,
  };
}

const unfinished = { installedServerId: "row" as StoreIntegration["installedServerId"] };

/** Records what the window asked for. `fail` makes the second try fail too. */
function backend({ fail = false } = {}) {
  const calls: string[] = [];
  return {
    calls,
    install: async ({ id }: { id: string }) => {
      calls.push(`install ${id}`);
      return { serverId: "new-row" as NonNullable<StoreIntegration["installedServerId"]> };
    },
    reconnect: async ({ serverId }: { serverId: string }) => {
      calls.push(`reconnect ${serverId}`);
      if (fail) throw new Error("Composio is still down");
      return { redirectUrl: null };
    },
  };
}

describe("ensureInstalled", () => {
  test("a listing that isn't installed yet is installed", async () => {
    const api = backend();
    expect(await ensureInstalled(listing({}), api)).toBe("new-row");
    expect(api.calls).toEqual(["install listing"]);
  });

  test("an unfinished install that needs no sign-in is connected again", async () => {
    const api = backend();
    expect(await ensureInstalled(listing(unfinished), api)).toBe("row");
    expect(api.calls).toEqual(["reconnect row"]);
  });

  test("if that fails too, the window hears about it", async () => {
    const api = backend({ fail: true });
    await expect(ensureInstalled(listing(unfinished), api)).rejects.toThrow("still down");
  });

  test("an unfinished sign-in keeps its row and goes back to the popup", async () => {
    for (const signIn of [{ authMode: "oauth" as const }, { composioConnect: true }]) {
      const api = backend();
      expect(await ensureInstalled(listing({ ...unfinished, ...signIn }), api)).toBe("row");
      expect(api.calls).toEqual([]);
    }
  });
});
