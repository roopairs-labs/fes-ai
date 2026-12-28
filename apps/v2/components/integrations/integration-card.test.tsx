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
  categories: ["Collaboration & Communication"],
  logo: { url: null },
  verified: false,
  connect: { via: "composio", toolkit: "gmail" },
  connection: {
    serverId: "gmail-row" as Id<"mcpServers">,
    status: "connected",
    error: null,
    connectedAt: null,
    account,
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

/** The name and the words of the first button on a card. */
const firstButton = (item: IntegrationItem) => {
  const [, name, words] = /<button[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/.exec(
    renderToStaticMarkup(<IntegrationCard item={item} busy={false} actions={actions} />),
  )!;
  return [name, words!.replace(/<[^>]*>/g, "")];
};

test("the button that fixes a connection names its app, starting with its own words", () => {
  const broken = (signIn: "composio" | "keys", status: "pending" | "needs_reconnect") => {
    const item = gmail(null);
    return { ...item, connection: { ...item.connection!, signIn, status } };
  };
  expect(firstButton(broken("composio", "pending"))).toEqual(["Finish connecting Gmail", "Finish"]);
  expect(firstButton(broken("composio", "needs_reconnect"))).toEqual([
    "Reconnect Gmail",
    "Reconnect",
  ]);
  expect(firstButton(broken("keys", "pending"))).toEqual(["Add keys for Gmail", "Add keys"]);
  expect(firstButton(broken("keys", "needs_reconnect"))).toEqual([
    "Replace keys for Gmail",
    "Replace keys",
  ]);
});

test("a sign-in that asks for more says so until it's finished, and other notes only before it starts", () => {
  const card = (status: "pending" | "needs_reconnect" | "connected", asksForMore: boolean) => {
    const item = gmail(null);
    const note = "Read the list.";
    return lines({ ...item, note, asksForMore, connection: { ...item.connection!, status } });
  };
  expect(card("pending", true)).toContain("Read the list.");
  expect(card("needs_reconnect", true)).toContain("Read the list.");
  expect(card("connected", true)).not.toContain("Read the list.");
  expect(card("pending", false)).not.toContain("Read the list.");
});

test("a connected card says which account signed in, when the app says", () => {
  expect(lines(gmail("sam@example.com"))).toEqual(["Connected", "sam@example.com"]);
  expect(lines(gmail(null))).toEqual(["Connected"]);
});
