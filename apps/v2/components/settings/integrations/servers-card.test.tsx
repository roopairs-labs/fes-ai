// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, isValidElement, type ComponentProps, type ReactNode } from "react";
import { ConvexError } from "convex/values";

import { mountInTest } from "@/components/team/mount-in-test";
import type { McpServer } from "@/lib/mcp-servers";

/* The list of custom servers on a page that stays open while the servers
   change elsewhere. Only the Convex hooks are stood in for, and only while
   this file's tests run. */

let active = false;
let servers: McpServer[] = [];
/** What the card asked our server to do, and why it refused, if it did. */
let asked: [string, unknown][] = [];
let refusal: string | null = null;
/** The inputs on the page by placeholder, and its buttons by name. */
let inputs = new Map<string, ComponentProps<"input">>();
let buttons = new Map<string, () => void>();

const bindings = { ...(await import("@/lib/mcp-servers")) };
const ask = (name: string) => async (args: unknown) => {
  asked.push([name, args]);
  if (refusal) throw new ConvexError(refusal);
  if (name === "addServer") return "added";
  return { ok: true, toolCount: 1, tools: [{ name: "find_assets" }] };
};
mock.module("@/lib/mcp-servers", () => ({
  ...bindings,
  useMcpServers: () =>
    active
      ? {
          servers,
          addServer: ask("addServer"),
          updateServer: ask("updateServer"),
          testConnection: ask("testConnection"),
        }
      : bindings.useMcpServers(),
}));
const input = { ...(await import("@/components/ui/input")) };
mock.module("@/components/ui/input", () => ({
  ...input,
  Input: (props: ComponentProps<typeof input.Input>) => {
    if (active) inputs.set(props.placeholder ?? "", props);
    return <input.Input {...props} />;
  },
}));
const label = (content: ReactNode): string =>
  Array.isArray(content)
    ? content.map(label).join("")
    : isValidElement<{ children?: ReactNode }>(content)
      ? label(content.props.children)
      : typeof content === "string"
        ? content
        : "";
const button = { ...(await import("@/components/ui/button")) };
mock.module("@/components/ui/button", () => ({
  ...button,
  Button: (props: ComponentProps<typeof button.Button>) => {
    if (active) buttons.set(props["aria-label"] ?? label(props.children), props.onClick as () => void);
    return <button.Button {...props} />;
  },
}));

const { ServersCard } = await import("./servers-card");

const server = (name: string, fields: Partial<McpServer> = {}): McpServer => ({
  id: name as McpServer["id"],
  name,
  url: `https://${name.toLowerCase()}.example.com/mcp`,
  enabled: true,
  fromStore: false,
  authMode: "headers",
  headers: [{ key: "X-Key", hasValue: true }],
  oauthConnected: false,
  needsReauth: false,
  updatedAt: 0,
  ...fields,
});

const URL_BOX = "https://mcp.example.com/mcp";
const NOTICE = "This server was removed while you were editing it. Add it again, or cancel.";
const NEW_URL = "https://new.example.com/mcp";

async function open(names: string[], props: ComponentProps<typeof ServersCard> = {}) {
  servers = names.map((name) => server(name));
  const page = await mountInTest(<ServersCard {...props} />);
  const redraw = async () => {
    inputs = new Map();
    buttons = new Map();
    await page.render(<ServersCard {...props} />);
  };
  return {
    ...page,
    async press(name: string) {
      const press = buttons.get(name);
      expect([name, typeof press]).toEqual([name, "function"]);
      await act(async () => press?.());
      await redraw();
    },
    async type(placeholder: string, value: string) {
      const event = { target: { value } } as React.ChangeEvent<HTMLInputElement>;
      await act(async () => inputs.get(placeholder)?.onChange?.(event));
      await redraw();
    },
    /** The list as it comes back once it changed somewhere else. */
    async hear(names: string[]) {
      servers = names.map((name) => server(name));
      await redraw();
    },
  };
}

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});
beforeEach(() => {
  asked = [];
  refusal = null;
  inputs = new Map();
  buttons = new Map();
});

describe("a server removed elsewhere while its form is open", () => {
  test("keeps its form, its place and what was typed, and says what happened", async () => {
    const page = await open(["Boiler", "Tracker", "Wiki"]);
    await page.press("Edit Tracker");
    await page.type(URL_BOX, NEW_URL);
    expect(page.text()).not.toContain(NOTICE);

    await page.hear(["Boiler", "Wiki"]);
    expect(page.text()).toMatch(/Boiler .* Tracker Removed .* Wiki/);
    expect(page.text()).toContain(NOTICE);
    expect(inputs.get(URL_BOX)?.value).toBe(NEW_URL);
    await page.unmount();
  });

  test("is added again as a new server, and its saved key is asked for", async () => {
    const page = await open(["Tracker"]);
    await page.press("Edit Tracker");
    expect([...inputs.keys()]).toContain("•••••• (unchanged)");

    await page.hear([]);
    expect([...inputs.keys()]).not.toContain("•••••• (unchanged)");
    expect(page.text().match(/Add server/g)).toHaveLength(1);
    await page.type("Bearer …", "a-new-key");
    await page.press("Test connection");
    await page.press("Add server");
    const typed = { url: "https://tracker.example.com/mcp", headers: [{ key: "X-Key", value: "a-new-key" }] };
    expect(asked).toEqual([
      ["testConnection", typed],
      ["addServer", { name: "Tracker", authMode: "headers", ...typed }],
      ["testConnection", { id: "added", ...typed }],
    ]);
    expect(page.text()).toContain("No servers yet.");
    await page.unmount();
  });

  test("stays where a list without servers is left out", async () => {
    const page = await open(["Tracker"], { hideWhenEmpty: true });
    await page.press("Edit Tracker");
    await page.type(URL_BOX, NEW_URL);
    await page.hear([]);
    expect(page.text()).toContain(NOTICE);
    expect(inputs.get(URL_BOX)?.value).toBe(NEW_URL);
    await page.press("Cancel");
    expect(page.text()).toBe("");
    await page.unmount();
  });

  test("goes when the form is closed", async () => {
    const page = await open(["Boiler", "Tracker"]);
    await page.press("Edit Tracker");
    await page.hear(["Boiler"]);
    await page.press("Cancel");
    expect(page.text()).toContain("Boiler");
    expect(page.text()).not.toContain("Tracker");
    await page.unmount();
  });
});

test("another server that's removed doesn't change an open form", async () => {
  const page = await open(["Boiler", "Tracker"]);
  await page.press("Edit Tracker");
  await page.type(URL_BOX, NEW_URL);
  await page.hear(["Tracker"]);
  expect(page.text()).not.toContain(NOTICE);
  await page.press("Save");
  expect(asked).toEqual([
    ["updateServer", { id: "Tracker", name: "Tracker", url: NEW_URL, headers: [{ key: "X-Key", value: undefined }] }],
  ]);
  await page.unmount();
});

test("why a save was refused stays until something is changed, the name included", async () => {
  const page = await open(["Boiler", "Tracker"]);
  await page.press("Edit Boiler");
  await page.type("Linear", "Tracker");
  refusal = "You already have a server called Tracker.";
  await page.press("Save");
  expect(page.text()).toContain(refusal);
  await page.type("Linear", "Tracker 2");
  expect(page.text()).not.toContain(refusal);

  refusal = null;
  await page.press("Test connection");
  await page.type("Linear", "Tracker 3");
  expect(page.text()).toContain("Connected · 1 tool");
  await page.unmount();
});

describe("a test that went well before saving", () => {
  const NAME_BOX = "Linear";
  const tests = () => asked.filter(([name]) => name === "testConnection").map(([, args]) => args);

  test("runs again on the saved server, which puts the result on its row", async () => {
    const page = await open([]);
    await page.press("Add server");
    await page.type(NAME_BOX, "Tracker");
    await page.type(URL_BOX, NEW_URL);
    await page.press("Test connection");
    await page.press("Add server");
    expect(tests()).toEqual([
      { url: NEW_URL, headers: [] },
      { id: "added", url: NEW_URL, headers: [] },
    ]);
    await page.unmount();
  });

  test("the same goes for a new address on a server you have", async () => {
    const page = await open(["Tracker"]);
    await page.press("Edit Tracker");
    await page.press("Remove header");
    await page.type(URL_BOX, NEW_URL);
    await page.press("Test connection");
    await page.press("Save");
    const saved = { id: "Tracker", url: NEW_URL, headers: [] };
    expect(tests()).toEqual([saved, saved]);
    await page.unmount();
  });

  test("isn't run again when something changed after it, or when nothing was tested", async () => {
    const page = await open([]);
    await page.press("Add server");
    await page.type(NAME_BOX, "Tracker");
    await page.type(URL_BOX, NEW_URL);
    await page.press("Test connection");
    await page.type(URL_BOX, `${NEW_URL}/v2`);
    await page.press("Add server");
    expect(tests()).toHaveLength(1);

    await page.press("Add server");
    await page.type(NAME_BOX, "Wiki");
    await page.type(URL_BOX, NEW_URL);
    await page.press("Add server");
    expect(tests()).toHaveLength(1);
    await page.unmount();
  });
});
