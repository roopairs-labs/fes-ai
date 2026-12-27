/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { sessionBody } from "./composioApi";

/* What one Composio connection may reach, and that a sign-in finishes once. */

const modules = import.meta.glob("/convex/**/*.ts");

test("a connection reaches one app, on one account, with the tools it lists", () => {
  const connection = {
    userId: "alice",
    toolkit: "gmail",
    authConfigId: "ac_1",
    connectedAccountId: "ca_1",
    tools: ["GMAIL_FETCH_EMAILS"],
  };
  expect(sessionBody(connection)).toEqual({
    user_id: "alice",
    toolkits: { enable: ["gmail"] },
    auth_configs: { gmail: "ac_1" },
    connected_accounts: { gmail: ["ca_1"] },
    tools: { gmail: { enable: ["GMAIL_FETCH_EMAILS"] } },
    // It can't add connections, run code, find other apps, or fall back to
    // Composio's own accounts.
    manage_connections: { enable: false },
    workbench: { enable: false },
    search: { enable: false },
    execute: { enable_multi_execute: false },
    instant: false,
    preload: { tools: "all" },
  });
});

test("of two callbacks for the same sign-in, only the first can finish it", async () => {
  const t = convexTest(schema, modules);
  const serverId = await t.run((ctx) =>
    ctx.db.insert("mcpServers", {
      userId: "alice",
      name: "Gmail",
      url: "https://backend.composio.dev/pending",
      enabled: true,
      composio: {
        toolkit: "gmail",
        status: "pending",
        attempt: { id: "attempt-1", connectedAccountId: "ca_1", startedAt: Date.now() },
      },
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  const callback = () =>
    t.mutation(internal.connectors.rows.useAttempt, { serverId, attemptId: "attempt-1" });
  expect(await callback()).toEqual({ status: "fresh", connectedAccountId: "ca_1" });
  expect(await callback()).toEqual({ status: "spent" });
});
