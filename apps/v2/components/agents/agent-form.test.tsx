// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { AgentPermissionMode } from "@whirl/backend/convex/agentKit/spec";
import { renderToStaticMarkup } from "react-dom/server";

/* What the agent form says about integrations and permissions. Only the lists
   it reads are stood in for, and only while this file's tests run. */

let active = false;
let connected: string[] = [];

const mcp = { ...(await import("@/lib/mcp-servers")) };
mock.module("@/lib/mcp-servers", () => ({
  ...mcp,
  useMcpServers: () =>
    active ? { servers: connected.map((name) => ({ name })) } : mcp.useMcpServers(),
}));
const store = { ...(await import("@/lib/skills-data")) };
mock.module("@/lib/skills-data", () => ({
  ...store,
  useInstalledSkills: () => (active ? [] : store.useInstalledSkills()),
}));
const custom = { ...(await import("@/lib/custom-skills")) };
mock.module("@/lib/custom-skills", () => ({
  ...custom,
  useCustomSkills: () => (active ? { skills: [] } : custom.useCustomSkills()),
}));

const features = { ...(await import("@/lib/deployment-features")) };
mock.module("@/lib/deployment-features", () => ({
  ...features,
  useDeploymentFeatures: () =>
    active
      ? { billing: false, search: false, memory: false, inviteEmail: false }
      : features.useDeploymentFeatures(),
}));

const { AgentForm, EMPTY_AGENT } = await import("./agent-form");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

/** The form's text, with these integrations connected. */
function formText(mode: AgentPermissionMode, names: string[] = []) {
  connected = names;
  return renderToStaticMarkup(
    <AgentForm
      initial={{ ...EMPTY_AGENT, permissions: { mode } }}
      submitLabel="Create agent"
      onSave={async () => {}}
      onCancel={() => {}}
    />,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}

/** The part between "Connected integrations" and "Skills". */
function integrationsPart(mode: AgentPermissionMode, names: string[]) {
  const text = formText(mode, names);
  expect(text).toContain(" Read-only Asks before actions ");
  return text.slice(text.indexOf("Connected integrations"), text.indexOf(" Skills ")).trim();
}

describe("integrations in the agent form", () => {
  test("a new agent starts read-only, and the form says it can't use them", () => {
    expect(integrationsPart(EMPTY_AGENT.permissions.mode, ["Gmail", "Work Orders"])).toBe(
      'Connected integrations Read-only agents can\'t use integrations. Choose "Asks before actions" below. Gmail Work Orders',
    );
  });

  test("an agent that asks before actions says when it asks", () => {
    expect(integrationsPart("ask_before_actions", ["Gmail"])).toBe(
      "Connected integrations The agent asks you in the chat each time before it uses one of these. Gmail",
    );
  });

  test.each(["read_only", "ask_before_actions"] as const)(
    "with nothing connected, it only says how to connect one (%s)",
    (mode: AgentPermissionMode) => {
      expect(integrationsPart(mode, [])).toBe(
        "Connected integrations No integrations connected yet. Add one from Integrations to let an agent use it.",
      );
    },
  );
});

test("the form says read-only is about integrations, not documents in the chat", () => {
  expect(formText("read_only")).toContain(
    "Permissions Never creates, sends or changes anything through an integration. With Documents on, it can still write documents in its own chat. Read-only",
  );
});
