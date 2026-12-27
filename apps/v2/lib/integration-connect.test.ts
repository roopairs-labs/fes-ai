// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { firstSignInUrl, saveKeys } from "./integration-connect";

const NEW = "new" as Id<"mcpServers">;
const SAVED = "saved" as Id<"mcpServers">;

describe("a first sign-in", () => {
  const app = { name: "MaintainX", url: "https://mcp.maintainx.com/mcp" };

  function fake({ start = async () => "https://vendor.test/authorize", remove = async () => {} } = {}) {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        addServer: async ({ authMode }: { authMode: string }) => (calls.push(`add ${authMode}`), NEW),
        startOAuth: async ({ id }: { id: string }) => {
          calls.push(`start ${id}`);
          return { authorizationUrl: await start() };
        },
        removeServer: async ({ id }: { id: string }) => {
          calls.push(`remove ${id}`);
          await remove();
        },
      },
    };
  }

  test("adds the app, then opens the vendor's page", async () => {
    const { calls, deps } = fake();
    expect(await firstSignInUrl(app, deps)).toBe("https://vendor.test/authorize");
    expect(calls).toEqual(["add oauth", "start new"]);
  });

  test("leaves nothing behind when the vendor can't be reached", async () => {
    const { calls, deps } = fake({
      start: () => Promise.reject(new Error("MaintainX didn't answer.")),
    });
    await expect(firstSignInUrl(app, deps)).rejects.toThrow("MaintainX didn't answer.");
    expect(calls).toEqual(["add oauth", "start new", "remove new"]);
  });

  test("says what went wrong first, even when cleaning up fails too", async () => {
    const { deps } = fake({
      start: () => Promise.reject(new Error("MaintainX didn't answer.")),
      remove: () => Promise.reject(new Error("Couldn't remove it.")),
    });
    await expect(firstSignInUrl(app, deps)).rejects.toThrow("MaintainX didn't answer.");
  });
});

describe("pasted keys", () => {
  const keys = {
    name: "Limble",
    url: "https://mcp.limblecmms.com/mcp",
    headers: [{ key: "Limble-Client-ID", value: "abc" }],
  };

  function fake(answer: { ok: boolean; error?: string }, { dropsAfterSaving = false } = {}) {
    const calls: string[] = [];
    return {
      calls,
      deps: {
        testConnection: async ({ id }: { id?: string }) => {
          calls.push(`test ${id ?? "unsaved"}`);
          if (id && dropsAfterSaving) throw new Error("Connection lost.");
          return { toolCount: 0, tools: [], ...answer };
        },
        addServer: async () => (calls.push("add"), NEW),
        updateServer: async ({ id }: { id: string }) => {
          calls.push(`update ${id}`);
        },
      },
    };
  }

  test("are saved once the app accepts them", async () => {
    const { calls, deps } = fake({ ok: true });
    expect(await saveKeys(keys, deps)).toBeNull();
    expect(calls).toEqual(["test unsaved", "add", "test new"]);
  });

  test("replace the old ones on the same connection", async () => {
    const { calls, deps } = fake({ ok: true });
    expect(await saveKeys({ ...keys, serverId: SAVED }, deps)).toBeNull();
    expect(calls).toEqual(["test unsaved", "update saved", "test saved"]);
  });

  test("that are refused change nothing", async () => {
    const { calls, deps } = fake({ ok: false, error: "401 Unauthorized" });
    expect(await saveKeys({ ...keys, serverId: SAVED }, deps)).toBe("401 Unauthorized");
    expect(calls).toEqual(["test unsaved"]);
  });

  test("count as saved even if the line drops right after", async () => {
    const { calls, deps } = fake({ ok: true }, { dropsAfterSaving: true });
    expect(await saveKeys(keys, deps)).toBeNull();
    expect(calls).toEqual(["test unsaved", "add", "test new"]);
  });

  test("still say something when the app gave no reason", async () => {
    const { deps } = fake({ ok: false });
    expect(await saveKeys(keys, deps)).toBe("No answer.");
  });
});
