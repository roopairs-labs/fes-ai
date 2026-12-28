import { describe, expect, test } from "bun:test";

import { normalizeToolkitSlug } from "../convex/connectors/catalog";
import { INTEGRATIONS } from "../convex/integrationRegistry/entries";
import type { IntegrationEntry, LiveIntegration } from "../convex/integrationRegistry/types";

/* The types make every field required. This catches what they can't: blank
   text, addresses that can't work, and the same app listed twice. */

function addressOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, host, pathname } = new URL(url);
  return protocol === "https:" ? host + pathname.replace(/\/+$/, "") : null;
}

function problemsIn(entries: readonly IntegrationEntry[]): string[] {
  const problems: string[] = [];
  const firstWith = new Map<string, string>();

  for (const entry of entries) {
    const say = (problem: string) => problems.push(`${entry.id || "(no id)"}: ${problem}`);
    const listOnce = (what: string, value: string) => {
      const key = `${what}:${value.trim().toLowerCase()}`;
      const first = firstWith.get(key);
      if (first === undefined) firstWith.set(key, entry.id);
      else say(`same ${what} as ${first}`);
    };

    if (!/^[a-z0-9-]+$/.test(entry.id)) say("id must be lowercase letters, digits or hyphens");
    if (!entry.name.trim()) say("no name");
    if (!entry.description.trim()) say("no description");
    if (!entry.source.why.trim()) say("no reason for its source");
    if (entry.status === "live" && entry.note !== undefined && !entry.note.trim()) say("empty note");
    listOnce("id", entry.id);
    listOnce("name", entry.name);

    if (entry.status !== "live") continue;
    const { connect } = entry;
    if ((entry.source.from === "composio") !== (connect.kind === "composio")) {
      say("connects through something other than its source");
    }
    if (connect.kind === "composio") {
      if (!connect.toolkit.trim()) say("no Composio toolkit");
      // Connections are saved under the normalized name, so any other spelling never finds them.
      else if (normalizeToolkitSlug(connect.toolkit) !== connect.toolkit) say("toolkit must be lowercase");
      if (connect.tools?.length === 0) say("empty tool list");
      if (connect.tools?.some((tool) => !tool.trim())) say("blank tool name");
      listOnce("toolkit", connect.toolkit);
      continue;
    }
    const address = addressOf(connect.url);
    if (address === null) say("address must be https");
    else listOnce("address", address);
    if (connect.kind === "headers") {
      const { fields } = connect;
      const names = new Set(fields.map((field) => field.key.trim().toLowerCase()));
      if (fields.length === 0 || fields.some((field) => !field.key.trim() || !field.label.trim())) say("no key names");
      else if (names.size < fields.length) say("same key twice");
    }
  }
  return problems;
}

const app = (over: Partial<LiveIntegration>): LiveIntegration => ({
  id: "acme",
  name: "Acme",
  description: "Work orders.",
  category: "Productivity & Project Management",
  logo: { file: "acme.svg" },
  source: { from: "vendor", why: "Acme runs its own MCP server." },
  status: "live",
  connect: { kind: "oauth", url: "https://mcp.acme.test/mcp" },
  ...over,
});

const viaComposio = (toolkit: string, tools?: string[]): Partial<LiveIntegration> => ({
  source: { from: "composio", why: "Acme has no MCP server." },
  connect: { kind: "composio", toolkit, tools },
});

test("every integration is complete and listed once", () => {
  expect(problemsIn(INTEGRATIONS)).toEqual([]);
});

/* People's connections are saved under these toolkits and addresses. Dropping
   or misspelling one leaves whoever connected it without its card. */
test("every app people can already connect is still here", () => {
  const live = INTEGRATIONS.flatMap((entry) =>
    entry.status === "live"
      ? [entry.connect.kind === "composio" ? entry.connect.toolkit : entry.connect.url]
      : [],
  );
  expect(live).toEqual(
    expect.arrayContaining([
      "gmail",
      "googlecalendar",
      "googlesheets",
      "googledrive",
      "outlook",
      "slack",
      "quickbooks",
      "hubspot",
      "salesforce",
      "notion",
      "airtable",
      "twilio",
      "square",
      "https://mcp.maintainx.com/mcp",
      "https://mcp.iris.gofmx.com/mcp/tools/mcp",
      "https://mcp.limblecmms.com/mcp",
    ]),
  );
});

describe("an incomplete entry fails the check", () => {
  const cases: [string, Partial<LiveIntegration>, string][] = [
    ["blank name", { name: " " }, "acme: no name"],
    ["blank description", { description: "" }, "acme: no description"],
    ["blank note", { note: "" }, "acme: empty note"],
    ["plain http address", { connect: { kind: "oauth", url: "http://mcp.acme.test/mcp" } }, "acme: address must be https"],
    ["unreadable address", { connect: { kind: "oauth", url: "mcp.acme.test" } }, "acme: address must be https"],
    ["no Composio toolkit", viaComposio(""), "acme: no Composio toolkit"],
    ["Composio toolkit in capitals", viaComposio("Acme"), "acme: toolkit must be lowercase"],
    ["empty tool list", viaComposio("acme", []), "acme: empty tool list"],
    ["blank tool name", viaComposio("acme", ["ACME_LIST_JOBS", " "]), "acme: blank tool name"],
    ["no reason for its source", { source: { from: "vendor", why: " " } }, "acme: no reason for its source"],
    [
      "source and connection disagree",
      { source: { from: "composio", why: "Acme has no MCP server." } },
      "acme: connects through something other than its source",
    ],
    [
      "no key names",
      { connect: { kind: "headers", url: "https://mcp.acme.test/mcp", fields: [{ key: "", label: "" }] } },
      "acme: no key names",
    ],
    [
      "key with no label",
      { connect: { kind: "headers", url: "https://mcp.acme.test/mcp", fields: [{ key: "Acme-Key", label: " " }] } },
      "acme: no key names",
    ],
    [
      "one of two keys has no name",
      {
        connect: {
          kind: "headers",
          url: "https://mcp.acme.test/mcp",
          fields: [
            { key: "Acme-Key", label: "Key" },
            { key: " ", label: "Secret" },
          ],
        },
      },
      "acme: no key names",
    ],
    [
      "same key twice",
      {
        connect: {
          kind: "headers",
          url: "https://mcp.acme.test/mcp",
          fields: [
            { key: "Acme-Key", label: "Key" },
            { key: "acme-key", label: "Secret" },
          ],
        },
      },
      "acme: same key twice",
    ],
    [
      "nothing to paste",
      { connect: { kind: "headers", url: "https://mcp.acme.test/mcp", fields: [] } },
      "acme: no key names",
    ],
    ["unusable id", { id: "Acme App" }, "Acme App: id must be lowercase letters, digits or hyphens"],
  ];
  test.each(cases)("%s", (_, over, problem) => {
    expect(problemsIn([app(over)])).toEqual([problem]);
  });
});

describe("the same app listed twice fails the check", () => {
  const other = { id: "other", name: "Other", connect: { kind: "oauth", url: "https://mcp.other.test/mcp" } } as const;
  const cases: [string, LiveIntegration[], string][] = [
    ["same id", [app({}), app({ ...other, id: "acme" })], "acme: same id as acme"],
    ["same name, other case", [app({}), app({ ...other, name: "ACME" })], "other: same name as acme"],
    [
      "same address, trailing slash",
      [app({}), app({ ...other, connect: { kind: "oauth", url: "https://MCP.acme.test/mcp/" } })],
      "other: same address as acme",
    ],
    [
      "same Composio toolkit",
      [app(viaComposio("acme")), app({ ...other, ...viaComposio("acme") })],
      "other: same toolkit as acme",
    ],
  ];
  test.each(cases)("%s", (_, entries, problem) => {
    expect(problemsIn(entries)).toEqual([problem]);
  });
});
