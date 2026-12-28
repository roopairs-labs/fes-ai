import { fieldsOfRead } from "@whirl/backend/convex/agentKit/knownTools";
import {
  COMPOSIO_MULTI_EXECUTE_TOOL,
  composioInnerCalls,
  describeGatedCall,
  nameWords,
} from "@whirl/backend/convex/agentKit/plainWords";

import { firstLines, hiddenCharacters, inReadingOrder, parsed, says } from "@/lib/approval-details";
import type { MessagePhase } from "@/lib/messages";

/* What an approval card shows without "Show details": each action in plain
   words, with what it sends as named fields. A field is only left out when we
   know the tool: one that just reads, or an empty box of one that doesn't. */

export type ShownText = {
  shown: string;
  /** The end of a long text, which opens in place. */
  more?: { rest: string; count: number };
};
export type FieldValue = ShownText | { items: FieldValue[] } | { fields: RequestField[] };
export type RequestField = { label: string; value: FieldValue };

export type RequestedAction = {
  line: string;
  fields: RequestField[];
  /** It sends something, and the request doesn't say to whom. */
  toUnknown: boolean;
};

export type ApprovalRequest = {
  actions: RequestedAction[];
  /** Everyone it reaches: people, phone numbers and channels. */
  reaches: string[];
  /** The name a server we don't know gave its tool, in quotes, for the note
   *  above the buttons. */
  outsideName: string | null;
  /** The first code written in place of a hidden character, if any. */
  code: string | null;
};

/** Deeper than this, a value is written as JSON. */
const MAX_DEPTH = 4;

const LABELS: Readonly<Record<string, string>> = {
  bcc: "Bcc",
  cc: "Cc",
  extra_recipients: "Also to",
  is_html: "HTML",
  recipient_email: "To",
  to: "To",
  to_email: "To",
  to_emails: "To",
};

/** Words in the name of a field that says who gets something. */
const RECIPIENT =
  /^(to|b?cc|(recipient|email|phone|channel|participant|attendee|invitee|guest|assignee|destination|webhook)s?)$/;
/** Words that make it about someone else: who it comes from, or who answers go to. */
const NOT_RECIPIENT = /^(from|sender|reply|organizer|owner)$/;
const SENDS = /^(sends?|forwards?|reply|replies|invites?|shares?)$/;
/** One address or name in a list, with commas inside quotes left alone. */
const ONE_OF_LIST = /(?:"[^"]*"|[^",;\n])+/g;
const DATE = /^\d{4}-\d{2}/;

const wordsOf = (name: string) => nameWords(name).map((word) => word.replace(/\d+$/, ""));

export function approvalRequest(phase: MessagePhase): ApprovalRequest {
  const hidden = hiddenCharacters();
  const tool = phase.tool ?? "";
  const calls = callsOf(phase);
  const lines =
    phase.actions && phase.actions.length > 0
      ? phase.actions
      : describeGatedCall({ name: phase.server ?? "a connected app" }, tool, phase.arguments).actions;
  const reached = new Set<string>();

  const actions = lines.map((line, at): RequestedAction => {
    const call = calls[at];
    if (!call) return { line, fields: [], toUnknown: false };
    const wording = phase.wording?.[at];
    if (wording === "reads") {
      return { line, fields: fieldsShownOfRead(call.tool, call.arguments, hidden.write), toUnknown: false };
    }
    const people = recipients(call.arguments);
    for (const person of people) reached.add(hidden.write(person));
    return {
      line,
      fields: fieldsOf(call.arguments, hidden.write, wording === "ours"),
      toUnknown:
        nameWords(call.tool).some((word) => SENDS.test(word)) && people.length === 0 && !namesSomeone(call.arguments),
    };
  });
  const outside = phase.wording?.includes("outside") ?? false;
  return {
    actions,
    reaches: [...reached],
    outsideName: outside ? (/“.*”/.exec(lines[0] ?? "")?.[0] ?? null) : null,
    code: hidden.first(),
  };
}

type Call = { tool: string; arguments: unknown };

/** The call behind each line. Composio's dispatcher holds several, and a server
 *  we don't know can give its own tool that name. */
function callsOf({ tool = "", arguments: raw, actions, wording }: MessagePhase): Call[] {
  if (tool === COMPOSIO_MULTI_EXECUTE_TOOL && wording?.[0] !== "outside") {
    const inner = composioInnerCalls(raw);
    if (inner && inner.length === actions?.length) {
      return inner.map((call) => ({ tool: call.slug, arguments: call.arguments }));
    }
  }
  return [{ tool, arguments: raw ? parsed(raw) : {} }];
}

type Write = (text: string) => string;

const isGroup = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fieldsShownOfRead(tool: string, args: unknown, write: Write): RequestField[] {
  if (!isGroup(args)) return [];
  return Object.entries(fieldsOfRead(tool)).flatMap(([name, label]) =>
    isEmpty(args[name]) || args[name] === "me" ? [] : [{ label, value: valueOf(args[name], write) }],
  );
}

function fieldsOf(args: unknown, write: Write, known: boolean): RequestField[] {
  if (!isGroup(args)) return isEmpty(args) ? [] : [{ label: "Request", value: valueOf(args, write) }];
  return ordered(args)
    .filter(([name, value]) => !(known && saysNothing(name, value)))
    .map(([name, value]) => ({ label: labelOf(name, write), value: valueOf(value, write, says(name) === "who") }));
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

/** In a tool we know: an empty box, or the setting it has anyway. */
const saysNothing = (name: string, value: unknown) =>
  isEmpty(value) || (name === "user_id" && value === "me") || (name === "is_html" && value === false);

/** In reading order, with To before Cc before Bcc, then the subject, and what
 *  it says last. */
function ordered(args: Record<string, unknown>): [string, unknown][] {
  const place = (name: string) => {
    const kind = says(name);
    const words = wordsOf(name);
    if (words.some((word) => word === "subject" || word === "title")) return 3;
    if (kind !== "who") return kind === "text" ? 5 : 4;
    if (words.includes("bcc")) return 2;
    if (words.includes("cc")) return 1;
    return words.some((word) => word === "extra" || word === "additional") ? 0.5 : 0;
  };
  return inReadingOrder(args).sort(([a], [b]) => place(a) - place(b));
}

function labelOf(name: string, write: Write): string {
  if (Object.hasOwn(LABELS, name)) return LABELS[name]!;
  if (!/^[\w .-]+$/.test(name)) return write(name);
  const label = nameWords(name).join(" ") || name;
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

function valueOf(value: unknown, write: Write, whole = false, depth = 0): FieldValue {
  if (value === null || value === undefined || value === "") return { shown: "Empty" };
  if (typeof value === "boolean") return { shown: value ? "Yes" : "No" };
  if (typeof value !== "object") return textOf(String(value), write, whole);
  if (depth >= MAX_DEPTH) return textOf(JSON.stringify(value), write, whole);
  if (Array.isArray(value)) {
    if (value.length === 0) return { shown: "None" };
    if (value.length === 1) return valueOf(value[0], write, whole, depth + 1);
    return { items: value.map((item) => valueOf(item, write, whole, depth + 1)) };
  }
  const entries = ordered(value as Record<string, unknown>);
  if (entries.length === 0) return { shown: "None" };
  return {
    fields: entries.map(([name, item]) => ({
      label: labelOf(name, write),
      value: valueOf(item, write, says(name) === "who" || (whole && says(name) !== "text"), depth + 1),
    })),
  };
}

/** Text as it is, with codes for what can't be seen. Line breaks stay. */
function textOf(text: string, write: Write, whole: boolean): ShownText {
  const plain = (part: string) => write(part.replace(/[\0-\x08\x0B-\x1F]/g, controlCode));
  const lines = text.replace(/\r\n/g, "\n");
  const long = whole ? null : firstLines(lines);
  if (!long) return { shown: plain(lines) };
  return { shown: plain(long.shown), more: { rest: plain(long.rest), count: long.count } };
}

const controlCode = (character: string) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** Everyone the fields of a call name as getting it, in the order shown. */
function recipients(args: unknown): string[] {
  if (!isGroup(args)) return [];
  return ordered(args).flatMap(([name, value]) => {
    const words = wordsOf(name);
    if (words.some((word) => NOT_RECIPIENT.test(word))) return [];
    const last = words.findLast((word) => RECIPIENT.test(word));
    if (last && says(name) !== "text") return namesIn(value);
    return Array.isArray(value) ? value.flatMap(recipients) : recipients(value);
  });
}

/** Whether a field may say who gets it, like `user`, without us being sure. */
const namesSomeone = (args: unknown) =>
  isGroup(args) && Object.entries(args).some(([name, value]) => says(name) === "who" && !isEmpty(value) && value !== "me");

function namesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(namesIn);
  if (isGroup(value)) {
    const inside = recipients(value);
    return inside.length > 0 ? inside : namesIn(value.address ?? value.name);
  }
  if (typeof value === "number") return [String(value)];
  if (typeof value !== "string" || DATE.test(value)) return [];
  return (value.match(ONE_OF_LIST) ?? [])
    // In "Jordan <jordan@example.com>" only the address says where it goes.
    .map((one) => /<([^<>]+)>\s*$/.exec(one)?.[1] ?? one)
    .map((one) => one.trim())
    .filter((one) => one !== "" && one !== "me");
}
