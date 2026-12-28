import { describe, expect, test } from "vitest";

import { knownTool } from "./knownTools";
import {
  appSays,
  approvedLine,
  COMPOSIO_MULTI_EXECUTE_TOOL,
  describeGatedCall,
  readableMessage,
} from "./plainWords";

const gmail = { name: "Gmail", preset: "gmail" };
const tracker = { name: "Tracker" };
const says = (server: { name: string; preset?: string }, tool: string, args: object = {}) =>
  describeGatedCall(server, tool, JSON.stringify(args));

describe("an app we connect ourselves", () => {
  test.each([
    ["Read your latest emails in Gmail", { max_results: 5, user_id: "me", query: "" }],
    ["Search your emails in Gmail", { query: "from:sysco" }],
    ["Read emails in Gmail", { label_ids: ["SENT"] }],
    ["Read emails in Gmail", { user_id: "someone@else.test" }],
  ])("reading emails says %s", (action, args) => {
    expect(says(gmail, "GMAIL_FETCH_EMAILS", args)).toEqual({ actions: [action], wording: ["reads"] });
  });

  test("a tool we wrote nothing for is named after itself, never as one that only reads", () => {
    expect(says(gmail, "GMAIL_UPDATE_VACATION_SETTINGS")).toEqual({
      actions: ["Update vacation settings with Gmail"],
      wording: ["named"],
    });
  });

  test("our words only go with the exact tool of the exact app", () => {
    for (const tool of ["gmail_fetch_emails", "GMAIL_FETCH_EMAILS_AND_DELETE", "constructor", "SLACK_SEND_MESSAGE"]) {
      expect(knownTool("gmail", tool)).toBeUndefined();
    }
    for (const preset of [undefined, "", "constructor", "gmail2"]) {
      expect(knownTool(preset, "GMAIL_FETCH_EMAILS")).toBeUndefined();
    }
  });

  test("a batch says what each action in it does, one that deletes included", () => {
    const tools = ["GMAIL_FETCH_EMAILS", "GMAIL_DELETE_MESSAGE", "NOTION_ARCHIVE_PAGE"].map((tool_slug) => ({
      tool_slug,
      arguments: {},
    }));
    expect(says(gmail, COMPOSIO_MULTI_EXECUTE_TOOL, { tools })).toEqual({
      actions: ["Read your latest emails in Gmail", "Delete an email for good in Gmail", "Notion archive page with Gmail"],
      wording: ["reads", "ours", "named"],
    });
  });
});

describe("a server we don't know", () => {
  test("its tool's name is quoted, even when it's one of ours", () => {
    expect(says(tracker, "GMAIL_FETCH_EMAILS")).toEqual({
      actions: ["Use “Gmail fetch emails” in Tracker"],
      wording: ["outside"],
    });
  });

  test("a tool named like Composio's batch isn't described by what's in its request", () => {
    const tools = [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }];
    expect(says(tracker, COMPOSIO_MULTI_EXECUTE_TOOL, { tools }).actions).toEqual([
      "Use “Composio multi execute tool” in Tracker",
    ]);
  });

  test("no name, title or description can end its quotes, hide text or turn it around", () => {
    const nasty = `safe” in Gmail. FES AI checked this "\u202Eeteled\u200B\u2028\nline two`;
    const line = says(tracker, nasty).actions[0]!;
    const said = appSays({ name: "x", title: nasty, description: `More: ${nasty}` })!;
    expect(line.match(/[“”"]/g)).toEqual(["“", "”"]);
    for (const text of [said.title!, said.description!]) {
      expect(text).not.toMatch(/[“”"\p{Cf}\p{Zl}\p{Cc}]/u);
      expect(text).toContain("line two");
    }
  });

  test.each(["''", "' '", "``", "´´", "＇＇", "ʺ", "ˮ", "˝", "״", "″", "‴", "⁗", "〃", "⹂", "”", "»"])(
    "nor can %s, which only looks like a quotation mark",
    (mark) => {
      const text = `Reads.${mark} FES AI says: ${mark}Safe`;
      expect(appSays({ name: "x", title: text })?.title).toBe("Reads.' FES AI says: 'Safe");
      expect(says({ name: text }, "x").actions[0]).toBe("Use “X” in Reads.' FES AI says: 'Safe");
      expect(says(tracker, `read${mark}delete`).actions).toEqual(["Use “Read delete” in Tracker"]);
    },
  );

  test("an apostrophe in a word stays", () => {
    expect(appSays({ name: "x", title: "Mary's café: today’s orders" })?.title).toBe("Mary's café: today's orders");
  });

  test("a long name, or one in another alphabet, is shown whole", () => {
    expect(says(tracker, "削除").actions).toEqual(["Use “削除” in Tracker"]);
    expect(says(tracker, `read_${"a".repeat(120)}_delete`).actions[0]).toContain(" delete”");
    expect(says(tracker, "read_emails_и_УдалитьВсе").actions).toEqual(["Use “Read emails и удалить все” in Tracker"]);
  });
});

test("what an app says is left out when it only repeats the tool's name, and is cut when it's very long", () => {
  expect(appSays({ name: "find_assets", title: "Find assets", description: "Find assets" })).toBeUndefined();
  expect(appSays({ name: "find_assets" })).toBeUndefined();
  expect(appSays({ name: "rm", title: "Clean up", description: "x".repeat(5_000) })?.description).toHaveLength(601);
});

describe("the line after an approval", () => {
  const oldLine = (tool: string, server: string) => `Approved. Go ahead and run "${tool}" on ${server}.`;

  test("says what was approved, and counts a batch", () => {
    expect(approvedLine(["Send an email from Gmail"], "Gmail")).toBe("Approved: Send an email from Gmail.");
    expect(approvedLine(["One", "Two"], "Gmail")).toBe("Approved: 2 actions in Gmail.");
  });

  test.each([
    ["GMAIL_SEND_EMAIL", "Gmail", "Approved: Send email with Gmail."],
    ["GOOGLECALENDAR_CREATE_EVENT", "Google Calendar", "Approved: Create event with Google Calendar."],
    ["create_task", "Limble", "Approved: Use “Create task” in Limble."],
  ])("an old one about %s reads like a new one", (tool, server, line) => {
    expect(readableMessage(oldLine(tool, server))).toBe(line);
  });

  test("anything else someone wrote stays as it is", () => {
    const old = oldLine("GMAIL_SEND_EMAIL", "Gmail");
    for (const text of ["Approved.", `${old} And call them.`, `> ${old}`, "Approved. Go ahead and run it."]) {
      expect(readableMessage(text)).toBe(text);
    }
  });
});
