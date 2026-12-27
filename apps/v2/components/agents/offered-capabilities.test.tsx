// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, type ComponentProps } from "react";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

import { STARTER_AGENTS } from "@whirl/backend/convex/agentKit/starters";
import { mountInTest } from "@/components/team/mount-in-test";
import type { AgentInput } from "@/lib/agents";

/* The Agents page and its form offer only what works here. The page and the
   form run for real; the Convex hooks are stood in for, and only while this
   file's tests run. */

let active = false;
let searchOn = false;
/** What pressing each chip group and button on the last screen does. */
const chips = new Map<string, (value: string) => void>();
const presses = new Map<string, () => void>();

const ANSWERS: Record<string, unknown> = {
  "agents:listAgents": { starters: STARTER_AGENTS, mine: [] },
  "mcpServers:listServers": [],
  get "features:get"() {
    return { billing: false, search: searchOn, memory: false };
  },
};
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () => (active ? { isLoading: false, isAuthenticated: true } : convex.useConvexAuth()),
  useQuery: (query: never, args: never) =>
    active ? ANSWERS[getFunctionName(query)] : convex.useQuery(query, args),
  useQueries: (requests: Record<string, { query: never }>) =>
    active
      ? Object.fromEntries(
          Object.entries(requests).map(([key, { query }]) => [key, ANSWERS[getFunctionName(query)]]),
        )
      : convex.useQueries(requests as never),
  useMutation: (ref: never) => (active ? async () => undefined : convex.useMutation(ref)),
  useAction: (ref: never) => (active ? async () => undefined : convex.useAction(ref)),
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  usePathname: () => (active ? "/agents" : navigation.usePathname()),
  useRouter: () => (active ? {} : navigation.useRouter()),
}));
const toggles = { ...(await import("./toggle-chips")) };
mock.module("./toggle-chips", () => ({
  ...toggles,
  ToggleChips: (props: ComponentProps<typeof toggles.ToggleChips>) => {
    if (active) chips.set(props["aria-label"] ?? "", props.onToggle);
    return <toggles.ToggleChips {...props} />;
  },
}));
const ui = { ...(await import("@/components/ui/button")) };
mock.module("@/components/ui/button", () => ({
  ...ui,
  Button: (props: ComponentProps<typeof ui.Button>) => {
    if (active) presses.set(String(props.children), props.onClick as () => void);
    return <ui.Button {...props} />;
  },
}));

const { AgentsView } = await import("./agents-view");
const { AgentForm, EMPTY_AGENT } = await import("./agent-form");

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const agentsPage = () => words(renderToStaticMarkup(<AgentsView />));

/** The form on a saved agent, open and ready to press. */
async function openForm(builtin: AgentInput["tools"]["builtin"]) {
  const saved: AgentInput[] = [];
  const form = await mountInTest(
    <AgentForm
      initial={{
        ...EMPTY_AGENT,
        name: "Night Crew",
        instructions: "Help the closing team.",
        tools: { builtin, integrations: [] },
      }}
      submitLabel="Save"
      onSave={async (input) => void saved.push(input)}
      onCancel={() => {}}
    />,
  );
  return { ...form, saved };
}

/* The form paints a remembered skill list on the next frame. No frames here. */
const frames = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };

beforeAll(() => {
  active = true;
  Object.assign(frames, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
});
beforeEach(() => {
  chips.clear();
  presses.clear();
});
afterAll(() => {
  active = false;
  delete frames.requestAnimationFrame;
  delete frames.cancelAnimationFrame;
});

describe("while web search is off", () => {
  beforeEach(() => {
    searchOn = false;
  });

  test("no agent on the page says it has it", () => {
    const page = agentsPage();
    expect(page).toContain("Parts Finder");
    expect(page).toContain("Manufacturer locators");
    expect(page).not.toContain("Web search");
  });

  test("the form doesn't offer it, and saving another change keeps it for later", async () => {
    const form = await openForm(["fes_directory", "web_search"]);
    expect(form.text()).toContain("FES Directory");
    expect(form.text()).not.toContain("Web search");

    await act(async () => chips.get("Built-in capabilities")?.("documents"));
    await act(async () => presses.get("Save")?.());
    expect(form.saved.map((agent) => agent.tools.builtin)).toEqual([
      ["fes_directory", "web_search", "documents"],
    ]);
    await form.unmount();
  });
});

test("with web search on, the agents that have it say so and the form offers it", async () => {
  searchOn = true;
  expect(agentsPage()).toContain("Web search");
  const form = await openForm([]);
  expect(form.text()).toContain("Web search");
  await form.unmount();
});

test("the form asks only what there is a choice about", async () => {
  const form = await openForm([]);
  expect(form.text()).toContain("Permissions");
  expect(form.text()).not.toContain("Starts from");
  expect(form.text()).not.toContain("coming soon");
  await form.unmount();
});
