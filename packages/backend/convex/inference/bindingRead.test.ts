import { afterEach, expect, test, vi } from "vitest";

import { readDeclaredSource } from "./bindingRead";

/* A live chart or page names its app and tool once, and the tool then runs
   with nobody watching. The last check before it does is on the app that is
   about to be asked. */

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a tool approved for one app doesn't run on another app with the same name", async () => {
  const fetch = vi.fn(async () => new Response("not in this test", { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  const read = await readDeclaredSource({
    // The tracker the tool was approved for has dropped out of this turn, and
    // the person's own server goes by the same name.
    servers: [{ name: "Tracker", url: "https://mcp.example.com/mcp", headers: [] }],
    integration: "Tracker",
    tool: "list_issues",
    args: {},
    allowlist: { tracker: ["list_issues"] },
    beforeRequest: async () => true,
  });
  expect(read).toMatchObject({ ok: false, kind: "refused" });
  expect(fetch).not.toHaveBeenCalled();
});
