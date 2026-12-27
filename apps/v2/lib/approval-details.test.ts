// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { approvalDetails } from "./approval-details";

const details = (call: unknown) => approvalDetails(JSON.stringify(call))!;
/** Everything on the card, with each long text opened. */
const opened = (call: unknown) =>
  details(call).parts.map((part) => (typeof part === "string" ? part : part.rest)).join("");
/** The names of the fields, from top to bottom. */
const fields = (call: unknown) => [...opened(call).matchAll(/"(\w+)": /g)].map(([, name]) => name);

const LETTER = `Hi Jordan,\n\n${"The motor needs replacing. ".repeat(40)}`;

describe("the details of a call that waits for approval", () => {
  test("say who it reaches first, then what's short, then long text", () => {
    const email = { body: LETTER, cc: ["sam@example.test"], is_html: false, recipient_email: "jordan@example.test", subject: "Cooler" };
    expect(fields(email)).toEqual(["cc", "recipient_email", "is_html", "subject", "body"]);
    expect(fields({ alsoSendTo: "#ops", a: 1, Channel: "#hvac" })).toEqual(["alsoSendTo", "Channel", "a"]);
    for (const name of ["user_ids", "guestList", "contact", "invitees", "Members", "ip_addresses", "callbackURL", "redirect_uri", "endpoint"]) {
      expect(fields({ a: 1, [name]: "x" })).toEqual([name, "a"]);
    }
    expect(fields({ a: 1, total: 2, topic: "x", accuracy: 3 })).toEqual(["a", "total", "topic", "accuracy"]);
  });

  test("tell who it reaches from text by the last word of a name", () => {
    const closed = (call: unknown) => details(call).parts.filter((part) => typeof part !== "string").length;
    for (const name of ["email_body", "userMessage", "link_text", "contact_notes", "email_body_html_2"]) {
      const call = { [name]: LETTER, contact_email: "jordan@example.test" };
      expect(fields(call)).toEqual(["contact_email", name]);
      expect(closed(call)).toBe(1);
    }
    expect(fields({ a: 1, message_to: "jordan@example.test" })).toEqual(["message_to", "a"]);
    expect(closed({ recipients: [{ email: "jordan@example.test", message: LETTER }] })).toBe(1);
  });

  test("keep that order inside each action of a batch", () => {
    const batch = { tools: [{ arguments: { body: LETTER, to: "jordan@example.test" }, tool_slug: "GMAIL_SEND_EMAIL" }] };
    expect(fields(batch)).toEqual(["tools", "tool_slug", "arguments", "to", "body"]);
  });

  test("read back as the same request", () => {
    const call = {
      to: ["a@example.test", "b@example.test"],
      body: LETTER,
      count: 3,
      rate: 0.5,
      urgent: true,
      none: null,
      empty: {},
      list: [],
      nested: { deeper: [{ quote: 'say "hi"', path: "C:\\temp" }] },
    };
    expect(JSON.parse(opened(call))).toEqual(call);
  });

  test("close long text after a whole word and count the rest", () => {
    const { parts } = details({ body: LETTER });
    const [closed] = parts.filter((part) => typeof part !== "string");
    const shown = parts[parts.indexOf(closed!) - 1] as string;
    expect(shown.length).toBeLessThan(260);
    expect(LETTER).toContain(`${JSON.parse(`${shown}"`)} `);
    expect(JSON.parse(`${shown}${closed!.rest}"`)).toBe(LETTER);
    expect(closed!.count).toBe(LETTER.length - JSON.parse(`${shown}"`).length);
  });

  test("show who it reaches in full", () => {
    const many = Array.from({ length: 40 }, (_, at) => `person${at}@example.test`).join(", ");
    const { parts } = details({ to: many, attendees: [{ address: many }], note: LETTER });
    expect(parts.filter((part) => typeof part !== "string")).toHaveLength(1);
    expect(parts.join("").split("person39@example.test")).toHaveLength(3);
  });

  test("don't close text that is only a little longer", () => {
    expect(details({ note: "x".repeat(300) }).parts.every((part) => typeof part === "string")).toBe(true);
  });

  test("write characters without a shape of their own as codes", () => {
    const { parts, code } = details({ to: "\u202Emoc.elpmaxe@ma\u200Bs\u202C", "sub\u00ADject": "Hi\u{E0068}\u{E0069}\u2028" });
    expect(parts.join("")).toBe(
      '{\n  "to": "\\u202emoc.elpmaxe@ma\\u200bs\\u202c",\n  "sub\\u00adject": "Hi\\u{e0068}\\u{e0069}\\u2028"\n}',
    );
    expect(code).toBe("\\u202e");
    expect(details({ body: `${LETTER}\u200B` }).code).toBe("\\u200b");
  });

  test("write the rest of a long run of accents or blanks as codes", () => {
    const shown = (text: string) => details({ text }).parts.join("");
    expect(shown(`e${"\u0301".repeat(7)}`)).toContain(`"e${"\u0301".repeat(5)}\\u0301\\u0301"`);
    expect(shown(`a${"\u00A0".repeat(4)}b`)).toContain('"a\u00A0\u00A0\\u00a0\\u00a0b"');
    expect(shown("a \u2800 \u2800b")).toContain('"a \u2800 \\u2800b"');
  });

  test("leave ordinary text and emoji alone", () => {
    const text = "\u3000\u3000冷蔵庫 Café ❤️ 👩‍🔧 👍🏽 1️⃣ 🇺🇸 תודה ညှို့ 3:00\u202FPM     $40 \\u202e";
    expect(details({ text }).code).toBeNull();
    expect(JSON.parse(opened({ text }))).toEqual({ text });
    expect(details({ text: "👍\uFE0F\uFE0F" }).code).toBe("\\ufe0f");
  });

  test("are left out when the call has none, and shown as they are when they aren't JSON", () => {
    expect(approvalDetails(undefined)).toBeNull();
    expect(approvalDetails("{}")).toBeNull();
    expect(approvalDetails("not json")!.parts.join("")).toBe('"not json"');
  });
});
