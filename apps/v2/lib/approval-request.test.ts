// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import { approvalRequest } from "./approval-request";
import type { FieldValue, RequestField } from "./approval-request-values";
import type { MessagePhase } from "./messages";

const phase = (args: object, extra: Partial<MessagePhase> = {}): MessagePhase => ({
  kind: "approval",
  server: "Gmail",
  tool: "GMAIL_SEND_EMAIL",
  actions: ["Send an email from Gmail"],
  wording: ["ours"],
  arguments: JSON.stringify(args),
  ...extra,
});

const say = (value: FieldValue): string => {
  if ("shown" in value) return value.shown;
  if ("items" in value) return `[${value.items.map(({ value }) => say(value)).join(", ")}]`;
  return `{${lines(value.fields).join(", ")}}`;
};
const lines = (fields: RequestField[]) => fields.map(({ label, value }) => `${label}: ${say(value)}`);
const fieldsOf = (shown: MessagePhase) => approvalRequest(shown).actions.map(({ fields }) => lines(fields));

describe("what a card shows without its details", () => {
  test("who gets an email comes first, then what it says", () => {
    const args = {
      body: "It's at 50F.",
      subject: "Walk-in",
      bcc: ["boss@acme.test"],
      cc: [],
      recipient_email: "ops@acme.test",
      is_html: false,
      user_id: "me",
    };
    expect(fieldsOf(phase(args))).toEqual([
      ["To: ops@acme.test", "User id: me", "Cc: Empty list", "Bcc: [boss@acme.test]", "Subject: Walk-in", "Body: It's at 50F.", "HTML: No"],
    ]);
    expect(approvalRequest(phase(args)).reaches).toEqual(["ops@acme.test", "boss@acme.test"]);
  });

  test("one that only reads shows every field, with friendly names where available", () => {
    const read = { tool: "GMAIL_FETCH_EMAILS", actions: ["Search your emails in Gmail"], wording: ["reads"] as const };
    const args = { query: "from:sysco", max_results: 5, user_id: "me" };
    expect(fieldsOf(phase(args, { ...read, wording: [...read.wording] }))[0]?.toSorted())
      .toEqual(["Mailbox: me", "Max results: 5", "Search for: from:sysco"]);
    expect(fieldsOf(phase({ user_id: "sam@acme.test" }, { ...read, wording: [...read.wording] }))).toEqual([["Mailbox: sam@acme.test"]]);
  });

  test("a tool we don't know hides nothing, empty and odd values included", () => {
    const args = { force: true, note: "", ids: [], where: { all: true }, user_id: "me" };
    for (const wording of [["named"], ["outside"], undefined] as MessagePhase["wording"][]) {
      expect(fieldsOf(phase(args, { tool: "delete_records", wording }))[0]?.toSorted()).toEqual([
        "Force: Yes",
        "Ids: Empty list",
        "Note: Empty text",
        "User id: me",
        "Where: {All: Yes}",
      ]);
    }
  });

  test("every field in a batch is shown, including the wrapper and action settings", () => {
    const tools = [
      { tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query: "sysco" }, optional_setting: false },
      { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "ops@acme.test" } },
    ];
    const batch = phase({ tools, mode: "sequential" }, {
      tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
      actions: ["Search your emails in Gmail", "Send an email from Gmail"],
      wording: ["reads", "ours"],
    });
    const result = approvalRequest(batch);
    expect(result.actions.map(({ line }) => line)).toEqual(batch.actions!);
    expect(lines(result.batchFields)).toEqual([
      "Mode: sequential",
      "Tools: [{Tool slug: GMAIL_FETCH_EMAILS, Optional setting: No, Arguments: {Query: sysco}}, {Tool slug: GMAIL_SEND_EMAIL, Arguments: {To: ops@acme.test}}]",
    ]);
  });

  test("a server's own tool named like that batch shows its whole request", () => {
    const tools = [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query: "sysco" } }];
    const fake = phase({ tools, wipe: true }, {
      tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
      actions: ["Use “Composio multi execute tool” in Tracker"],
      wording: ["outside"],
    });
    expect(fieldsOf(fake)[0]).toContain("Wipe: Yes");
  });

  test("a request that isn't JSON is shown as it is", () => {
    expect(fieldsOf(phase({}, { arguments: "to: ops" }))).toEqual([["Request: to: ops"]]);
  });

  test("hidden characters are codes, in names of fields too", () => {
    const { actions, reaches, code } = approvalRequest(phase({ to: "ops\u200B@acme.test", "no\u202Ete": "x" }));
    expect(actions.flatMap(({ fields }) => lines(fields))).toEqual(["To: ops\\u200b@acme.test", "no\\u202ete: x"]);
    expect(reaches).toEqual(["ops\\u200b@acme.test"]);
    expect(code).toBe("\\u200b");
  });

  test("long text and addresses are both complete in the plain view", () => {
    const [{ fields } = { fields: [] }] = approvalRequest(
      phase({ body: "word ".repeat(200), to: `${"a".repeat(400)}@acme.test` }),
    ).actions;
    const [to, body] = fields.map(({ value }) => value);
    expect(to).toEqual({ shown: `${"a".repeat(400)}@acme.test`, scroll: true });
    expect(body).toEqual({ shown: "word ".repeat(200), scroll: true });
  });

  test("only app-supplied values are current, matched by their exact paths", () => {
    const input = {
      jobId: 1042, status: "Ready for review",
      changes: [{ startsAt: "08:30" }],
      current_values: { status: "This is a requested field, not current data." },
    };
    const extra = {
      tool: "update_job",
      server: "Acme Jobs",
      actions: undefined,
      wording: undefined,
      currentValues: JSON.stringify({
        readAt: 1798545600000,
        fields: [
          { path: ["status"], value: "Scheduled" },
          { path: ["changes", 0, "startsAt"], value: null },
        ],
      }),
    };
    const [{ fields } = { fields: [] }] = approvalRequest(phase(input, extra)).actions;
    expect(fields.find(({ label }) => label === "Status")).toEqual({
      label: "Status", current: { shown: "Scheduled" }, value: { shown: "Ready for review" },
    });
    expect(fields.find(({ label }) => label === "Changes")?.value).toMatchObject({
      items: [{ value: { fields: [{ label: "Starts at", current: { shown: "Null" }, value: { shown: "08:30" } }] } }],
    });
    expect(fields.find(({ label }) => label === "Current values")).not.toHaveProperty("current");
  });
});

describe("who it reaches", () => {
  test.each([
    [{ to: "Jordan <jordan@acme.test>, sam@acme.test" }, ["jordan@acme.test", "sam@acme.test"]],
    [{ to: '"Reyes, Jordan" <jordan@acme.test>' }, ["jordan@acme.test"]],
    [{ attendees: [{ email: "a@acme.test" }, { email: "b@acme.test" }] }, ["a@acme.test", "b@acme.test"]],
    [{ message: { toRecipients: [{ emailAddress: { address: "a@acme.test" } }] } }, ["a@acme.test"]],
    [{ channel: "#kitchen", text: "to: nobody" }, ["#kitchen"]],
    [{ from_email: "me@acme.test", reply_to: "me@acme.test", email_body: "hi" }, []],
    [{ time_from: "2026-12-27", to: "2026-12-28" }, []],
  ])("%j", (args: object, reaches: string[]) => {
    expect(approvalRequest(phase(args)).reaches).toEqual(reaches);
  });

  test("a send that names nobody says so, and a task doesn't", () => {
    const unknown = (tool: string, args = {}) => approvalRequest(phase(args, { tool })).actions[0]?.toUnknown;
    expect(unknown("GMAIL_SEND_DRAFT", { draft_id: "r1", user_id: "me" })).toBe(true);
    expect(unknown("send_message", { user: "U123", text: "hi" })).toBe(false);
    expect(unknown("GMAIL_SEND_EMAIL", { to: "ops@acme.test" })).toBe(false);
    expect(unknown("create_task", { title: "Fix it" })).toBe(false);
  });
});

test("only a server we don't know has its tool's name repeated by the buttons", () => {
  const actions = ["Use “Delete all” in Tracker"];
  const named = (wording: MessagePhase["wording"]) => approvalRequest(phase({}, { actions, wording })).outsideName;
  expect(named(["outside"])).toBe("“Delete all”");
  for (const wording of [["named"], ["ours"], undefined] as MessagePhase["wording"][]) expect(named(wording)).toBeNull();
});
