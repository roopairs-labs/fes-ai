// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { IntegrationItem } from "@/lib/integration-list";
import { IntegrationCard } from "./integration-card";

const nothing = () => {};
const actions = {
  connect: nothing,
  reconnect: nothing,
  setEnabled: nothing,
  disconnect: nothing,
  dismiss: nothing,
};

const gmail = (account: string | null): IntegrationItem => ({
  id: "gmail",
  name: "Gmail",
  description: "Read and send email.",
  category: "Email and calendar",
  logo: { url: null },
  verified: false,
  connect: { via: "composio", toolkit: "gmail" },
  connection: {
    serverId: "gmail-row" as Id<"mcpServers">,
    status: "connected",
    error: null,
    connectedAt: null,
    account,
    needsPermission: false,
    signIn: "composio",
    canRevoke: true,
  },
  reminders: [],
});

/** The lines under the app's name. */
const lines = (item: IntegrationItem) =>
  renderToStaticMarkup(<IntegrationCard item={item} busy={false} actions={actions} />)
    .split("</h3>")[1]!
    .split(/<[^>]*>/)
    .filter(Boolean);

test("a connected card says which account signed in, when the app says", () => {
  expect(lines(gmail("sam@example.com"))).toEqual(["Connected", "sam@example.com"]);
  expect(lines(gmail(null))).toEqual(["Connected"]);
});
