import { describe, expect, test } from "bun:test";

import { assistantHistoryEvents } from "../convex/inference/attachments";

/* What the next message in a chat says about the connected apps an earlier
   reply used. Tool answers are not sent again, so an app's tool list is gone
   by then. */

const events = (...phases: object[]) => assistantHistoryEvents({ phases: phases as never }).join("\n");

const listed = { kind: "mcp", server: "Salesforce", tool: "mcp_list_tools", ok: true };
const updated = { kind: "mcp", server: "Salesforce", tool: "SALESFORCE_UPDATE_OPPORTUNITY", ok: true };

describe("a follow-up about a connected app", () => {
  test("may read the app's tool list again", () => {
    expect(events(listed)).toBe("");
  });

  test("may read it again after the first try failed", () => {
    expect(events({ ...listed, ok: false })).toBe("");
  });

  test("still knows which actions already ran", () => {
    const shown = events(listed, updated);
    expect(shown).toContain("Salesforce · SALESFORCE_UPDATE_OPPORTUNITY (succeeded). Do not repeat");
    expect(shown).not.toContain("mcp_list_tools");
  });
});
