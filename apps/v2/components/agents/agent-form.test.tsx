// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AgentPermissionMode } from "@whirl/backend/convex/agentKit/spec";
import { renderToStaticMarkup } from "react-dom/server";

import { mountInTest } from "../team/mount-in-test";

/* What the agent form says about integrations and skills. Only the lists it reads are
   stood in for, and only while this file's tests run. One that hasn't arrived yet is
   undefined, or null for the ready-made skills. */

let active = false;
let connected: string[] | undefined = [];
let paused: string[] = [];
let installed: { name: string; enabled: boolean; available?: boolean }[] | null = [];
let written: { name: string; enabled: boolean }[] | undefined = [];

const mcp = { ...(await import("@/lib/mcp-servers")) };
mock.module("@/lib/mcp-servers", () => ({
  ...mcp,
  useMcpServers: () =>
    active
      ? { servers: connected?.map((name) => ({ name, enabled: !paused.includes(name) })) }
      : mcp.useMcpServers(),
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
afterAll(() => {
  active = false;
});
beforeEach(() => {
  paused = [];
  installed = [];
  written = [];
});

type Group = "Integrations" | "Skills";

/** What a group of choices offers, in order, and whether each is picked. */
function chips(group: Group, saved: string[] = []) {
  const markup = renderToStaticMarkup(
    <AgentForm
      initial={{ ...EMPTY_AGENT, tools: { builtin: [], integrations: saved }, skills: saved }}
      submitLabel="Save"
      onSave={async () => {}}
      onCancel={() => {}}
    />,
  );
  const [, inside = ""] = markup.split(`role="group" aria-label="${group}"`);
  return [
    ...inside
      .split("</div>")[0]!
      .matchAll(/<button[^>]* aria-pressed="(true|false)"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)<\/button>/g),
  ].map(([, pressed, label]) => ({ label, picked: pressed === "true" }));
}

const offered = (group: Group, saved?: string[]) => chips(group, saved).map(({ label }) => label);
const picked = (group: Group, saved?: string[]) =>
  chips(group, saved).flatMap((chip) => (chip.picked ? [chip.label] : []));

/** The form's text between "Connected integrations" and "Skills". */
function integrationsPart(mode: AgentPermissionMode, names: string[]) {
  connected = names;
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

describe("while the lists are still loading", () => {
  const form = () =>
    renderToStaticMarkup(
      <AgentForm initial={EMPTY_AGENT} submitLabel="Create agent" onSave={async () => {}} onCancel={() => {}} />,
    );

  test("what the agent has is there under its plain name, and nothing is called missing", () => {
    connected = written = undefined;
    installed = null;
    expect(picked("Integrations", ["Gmail"])).toEqual(["Gmail"]);
    expect(picked("Skills", ["Quote format"])).toEqual(["Quote format"]);
  });

  test("one list of skills isn't enough to call a skill missing", () => {
    installed = [];
    written = undefined;
    expect(offered("Skills", ["Quote format"])).toEqual(["Quote format"]);
    installed = null;
    written = [];
    expect(offered("Skills", ["Quote format"])).toEqual(["Quote format"]);
  });

  test("a new agent isn't told there is nothing, until that's known", () => {
    connected = written = undefined;
    installed = null;
    expect(form()).not.toContain("No integrations connected yet.");
    expect(form()).not.toContain("No skills installed yet.");
    connected = installed = written = [];
    expect(form()).toContain("No integrations connected yet.");
    expect(form()).toContain("No skills installed yet.");
  });
});

describe("what chats can't use right now", () => {
  test("a paused server or skill says so", () => {
    connected = ["Gmail", "Work Orders"];
    paused = ["Work Orders"];
    installed = [
      { name: "Weekly report", enabled: true, available: true },
      { name: "Food safety", enabled: false, available: true },
    ];
    written = [{ name: "Quote format", enabled: false }];
    expect(offered("Integrations")).toEqual(["Gmail", "Work Orders (paused)"]);
    expect(offered("Skills")).toEqual(["Weekly report", "Food safety (paused)", "Quote format (paused)"]);
  });

  test("a ready-made skill that was taken down or waits for review isn't offered", () => {
    installed = [
      { name: "Removed skill", enabled: true, available: false },
      { name: "Unavailable skill", enabled: true, available: false },
      /* A row saved in the browser from before the server said. */
      { name: "Weekly report", enabled: true },
    ];
    expect(offered("Skills")).toEqual(["Weekly report"]);
  });

  test("what an agent has and you don't any more stays on it, and a skill isn't something you connect", () => {
    connected = ["Gmail"];
    expect(offered("Integrations", ["Limble"])).toEqual(["Gmail", "Limble (not connected)"]);
    expect(offered("Skills", ["Quote format"])).toEqual(["Quote format (not available)"]);
  });

  test("of two with the same name, the one that's on is offered, once", () => {
    installed = [{ name: "Quote format", enabled: false, available: true }];
    written = [{ name: "quote format", enabled: true }];
    expect(offered("Skills")).toEqual(["quote format"]);
  });

  test("a skill the agent has shows as picked and comes off, also when its namesake is spelled differently", async () => {
    written = [
      { name: "Quote format", enabled: false },
      { name: "quote format", enabled: true },
    ];
    expect(picked("Skills")).toEqual([]);
    expect(picked("Skills", ["Quote format"])).toEqual(["quote format"]);

    /** The skills that are saved after pressing the chip this often. */
    const savedAfter = async (presses: number) => {
      let saved: readonly string[] | null = null;
      const page = await mountInTest(
        <AgentForm
          initial={{ ...EMPTY_AGENT, name: "Cooler Desk", instructions: "Ask first.", skills: ["Quote format"] }}
          submitLabel="Save"
          onSave={async ({ skills }) => {
            saved = skills;
          }}
          onCancel={() => {}}
        />,
      );
      for (let i = 0; i < presses; i++) await page.press("quote format");
      await page.press("Save");
      await page.unmount();
      return saved;
    };
    expect(await savedAfter(0)).toEqual(["Quote format"]);
    expect(await savedAfter(1)).toEqual([]);
    expect(await savedAfter(2)).toEqual(["quote format"]);
  });

  test("the same goes for a server", () => {
    connected = ["work orders"];
    expect(picked("Integrations", ["Work Orders"])).toEqual(["work orders"]);
  });
});
