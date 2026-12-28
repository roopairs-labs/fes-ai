// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { Connection, IntegrationItem } from "@/lib/integration-list";
import type { MessagePhase } from "@/lib/messages";
import { ReconnectCard, serversToReconnect } from "./reconnect-card";

/* What a reply offers when an app's sign-in had expired. */

const call = (reconnectServerId?: string): MessagePhase => ({
  kind: "mcp",
  server: "Gmail",
  tool: "GMAIL_FETCH_EMAILS",
  ok: false,
  ...(reconnectServerId ? { reconnectServerId } : {}),
});

function card(status: Connection["status"], signIn: Connection["signIn"] = "composio"): string {
  const item: IntegrationItem = {
    id: "gmail",
    name: "Gmail",
    description: "",
    category: "Email",
    logo: { url: null },
    verified: false,
    connect: { via: "composio", toolkit: "gmail" },
    connection: {
      serverId: "server-gmail" as Id<"mcpServers">,
      status,
      error: null,
      connectedAt: 1,
      account: null,
      signIn,
      canRevoke: true,
    },
    reminders: [],
  };
  return renderToStaticMarkup(<ReconnectCard item={item} busy={false} onReconnect={() => {}} />);
}

test("a reply offers each app it lost the sign-in for once, and no other failed call", () => {
  expect(serversToReconnect([call("gmail"), call(), call("gmail"), call("drive")])).toEqual(["gmail", "drive"]);
  expect(serversToReconnect([call()])).toEqual([]);
  expect(serversToReconnect(undefined)).toEqual([]);
});

test("it says what is wrong in plain words, with one button", () => {
  const html = card("needs_reconnect");
  expect(html).toContain("Gmail needs you to sign in again.");
  expect(html).toContain('aria-label="Reconnect: Gmail"');
  expect(html).not.toMatch(/401|credential|error/i);
});

test("an app that takes keys asks for new ones", () => {
  const html = card("needs_reconnect", "keys");
  expect(html).toContain("Gmail no longer accepts your keys.");
  expect(html).toContain('aria-label="Replace keys: Gmail"');
});

test("once it is connected again, the button is gone and the card says so", () => {
  for (const status of ["connected", "finishing"] as const) expect(card(status)).not.toContain("<button");
  expect(card("connected")).toContain("Gmail is connected.");
  expect(card("finishing")).toContain("Finishing Gmail&#x27;s setup");
});
