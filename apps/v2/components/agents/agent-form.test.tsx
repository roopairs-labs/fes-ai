// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AgentPermissionMode } from "@whirl/backend/convex/agentKit/spec";
import { ConvexError } from "convex/values";
import { renderToStaticMarkup } from "react-dom/server";

import { mountInTest } from "@/components/team/mount-in-test";
import type { AgentInput } from "@/lib/agents";
import type { McpServer } from "@/lib/mcp-servers";

/* What the agent form offers and says, and what it does with a refused save.
   Only the lists it reads are stood in for, and only while this file's tests
   run. A list that is undefined hasn't arrived yet. */

type Skill = { name: string; enabled: boolean };

let active = false;
let connected: (Partial<McpServer> & { name: string; enabled: boolean })[] | undefined = [];
let installed: Skill[] | undefined = [];
let written: Skill[] | undefined = [];

const on = (name: string) => ({ name, enabled: true });
const paused = (name: string) => ({ name, enabled: false });

const mcp = { ...(await import("@/lib/mcp-servers")) };
mock.module("@/lib/mcp-servers", () => ({
  ...mcp,
  useMcpServers: () => (active ? { servers: connected } : mcp.useMcpServers()),
}));
const store = { ...(await import("@/lib/skills-data")) };
mock.module("@/lib/skills-data", () => ({
  ...store,
  useInstalledSkills: () => (active ? installed : store.useInstalledSkills()),
}));
const custom = { ...(await import("@/lib/custom-skills")) };
mock.module("@/lib/custom-skills", () => ({
  ...custom,
  useCustomSkills: () => (active ? { skills: written } : custom.useCustomSkills()),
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
beforeEach(() => {
  connected = [];
  installed = [];
  written = [];
});
afterAll(() => {
  active = false;
});

/** The form's text between "Connected integrations" and "Skills". */
function integrationsPart(mode: AgentPermissionMode, names: string[]) {
  connected = names.map(on);
  const text = renderToStaticMarkup(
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

const NIGHT_CREW: AgentInput = {
  ...EMPTY_AGENT,
  name: "Night Crew",
  instructions: "Help the closing team.",
};

/** The form for an agent that already uses these. */
function formFor({ integrations = [], skills = [] }: { integrations?: string[]; skills?: string[] }) {
  return renderToStaticMarkup(
    <AgentForm
      initial={{ ...NIGHT_CREW, tools: { ...NIGHT_CREW.tools, integrations }, skills }}
      submitLabel="Save"
      onSave={async () => {}}
      onCancel={() => {}}
    />,
  );
}

/** One group's choices, with a check in front of the ones the agent has. */
function choices(html: string, group: "Integrations" | "Skills") {
  const inside = html.split(`aria-label="${group}"`)[1]?.split("</div>")[0] ?? "";
  return [...inside.matchAll(/aria-pressed="(true|false)"[^>]*>(.*?)<\/button>/g)].map(
    ([, pressed, label = ""]) => (pressed === "true" ? "\u2713 " : "") + label.replace(/<[^>]+>/g, ""),
  );
}

describe("what the agent can use", () => {
  test("nothing is called missing before the lists arrive", () => {
    connected = installed = written = undefined;
    const saved = formFor({ integrations: ["Gmail"], skills: ["Cooler checklist"] });
    expect(choices(saved, "Integrations")).toEqual(["\u2713 Gmail"]);
    expect(choices(saved, "Skills")).toEqual(["\u2713 Cooler checklist"]);
    const empty = formFor({});
    expect(empty).not.toContain("No integrations connected yet");
    expect(empty).not.toContain("No skills installed yet");
  });

  test("once they have, what the agent lost says so", () => {
    const saved = formFor({ integrations: ["Gmail"], skills: ["Cooler checklist"] });
    expect(choices(saved, "Integrations")).toEqual(["\u2713 Gmail (not connected)"]);
    expect(choices(saved, "Skills")).toEqual(["\u2713 Cooler checklist (not connected)"]);
  });

  test("what can't be used right now says why", () => {
    connected = [
      on("Work Orders"),
      paused("Gmail"),
      { ...on("Slack"), authMode: "oauth", oauthConnected: true, needsReauth: true },
      { ...on("Dispatch"), authMode: "oauth", oauthConnected: false },
    ];
    installed = [on("Closing list")];
    written = [paused("Cooler checklist")];
    const form = formFor({ integrations: ["Gmail"] });
    expect(choices(form, "Integrations")).toEqual([
      "Work Orders",
      "\u2713 Gmail (paused)",
      "Slack (needs reconnecting)",
      "Dispatch (not connected yet)",
    ]);
    expect(choices(form, "Skills")).toEqual(["Closing list", "Cooler checklist (paused)"]);
  });

  test("two skills with one name are one choice, and it works while either does", () => {
    installed = [on("Cooler checklist")];
    written = [paused("Cooler checklist")];
    expect(choices(formFor({ skills: ["Cooler checklist"] }), "Skills")).toEqual([
      "\u2713 Cooler checklist",
    ]);
  });

  test("an app whose name only changed case is still on, and can be taken away", async () => {
    connected = [on("WORK ORDERS")];
    const initial = { ...NIGHT_CREW, tools: { ...NIGHT_CREW.tools, integrations: ["Work Orders"] } };
    expect(choices(formFor(initial.tools), "Integrations")).toEqual(["\u2713 WORK ORDERS"]);

    const saved: string[][] = [];
    const form = await mountInTest(
      <AgentForm
        initial={initial}
        submitLabel="Save"
        onSave={async ({ tools }) => void saved.push(tools.integrations)}
        onCancel={() => {}}
      />,
    );
    await form.press("WORK ORDERS");
    await form.press("Save");
    expect(saved).toEqual([[]]);
    await form.unmount();
  });
});

describe("a save that is refused", () => {
  test("says why in the form, which stays open, until the next try", async () => {
    const answers = [new ConvexError("You can have up to 20 agents. Delete one first."), null];
    let closed = 0;
    const form = await mountInTest(
      <AgentForm
        initial={NIGHT_CREW}
        submitLabel="Create agent"
        onSave={async () => {
          const refusal = answers.shift();
          if (refusal) throw refusal;
        }}
        onCancel={() => void closed++}
      />,
    );
    await form.press("Create agent");
    expect(form.text()).toContain("You can have up to 20 agents. Delete one first.");
    expect(closed).toBe(0);
    await form.press("Create agent");
    expect(form.text()).not.toContain("You can have up to 20 agents.");
    expect(closed).toBe(1);
    await form.unmount();
  });

  test("the instructions take more than fits, so the end isn't dropped without a word", () => {
    expect(formFor({})).toContain("<textarea");
    expect(formFor({})).not.toMatch(/<textarea[^>]*maxlength/i);
  });
});
