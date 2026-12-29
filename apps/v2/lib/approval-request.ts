import { fieldsOfRead } from "@whirl/backend/convex/agentKit/knownTools";
import { changeFields } from "@whirl/backend/convex/agentKit/partialApproval";
import {
  COMPOSIO_MULTI_EXECUTE_TOOL,
  composioInnerCalls,
  describeGatedCall,
  nameWords,
} from "@whirl/backend/convex/agentKit/plainWords";

import { hiddenCharacters, parsed, says } from "@/lib/approval-details";
import { isGroup, ordered, requestFields, type RequestField, wordsOf } from "@/lib/approval-request-values";
import type { MessagePhase } from "@/lib/messages";

export type RequestedAction = {
  line: string;
  fields: RequestField[];
  /** It sends something, and the request doesn't say to whom. */
  toUnknown: boolean;
};

export type ApprovalRequest = {
  actions: RequestedAction[];
  batchFields: RequestField[];
  changeFields?: SelectableChange[];
  readAt?: number;
  /** Everyone it reaches: people, phone numbers and channels. */
  reaches: string[];
  /** The name a server we don't know gave its tool, in quotes, for the note
   *  above the buttons. */
  outsideName: string | null;
  /** The first code written in place of a hidden character, if any. */
  code: string | null;
};

export type SelectableChange = { name: string; label: string; values: RequestField[] };

/** Words in the name of a field that says who gets something. */
const RECIPIENT =
  /^(to|b?cc|(recipient|email|phone|channel|participant|attendee|invitee|guest|assignee|destination|webhook)s?)$/;
/** Words that make it about someone else: who it comes from, or who answers go to. */
const NOT_RECIPIENT = /^(from|sender|reply|organizer|owner)$/;
const SENDS = /^(sends?|forwards?|reply|replies|invites?|shares?)$/;
/** One address or name in a list, with commas inside quotes left alone. */
const ONE_OF_LIST = /(?:"[^"]*"|[^",;\n])+/g;
const DATE = /^\d{4}-\d{2}/;

export function approvalRequest(phase: MessagePhase): ApprovalRequest {
  const hidden = hiddenCharacters();
  const tool = phase.tool ?? "";
  const args = phase.arguments ? parsed(phase.arguments) : {};
  const fields = requestFields(hidden.write, phase.currentValues);
  const partial = phase.partialApproval;
  const fixed = partial && isGroup(args)
    ? Object.fromEntries(Object.entries(args).filter(([name]) => name !== partial.changes))
    : args;
  const requestedChanges = partial ? changeFields(args, partial.changes) ?? [] : [];
  const changes = requestedChanges.filter(({ name }) => partial?.fields.includes(name))
    .map(({ name, entries }) => ({
      name,
      label: name.split(".").map(fields.label).join(" › "),
      values: entries.map(({ path, value }) => {
        const row = path.find((part) => typeof part === "number");
        return fields.field(fields.label(row ?? path.at(-1)!), value, path);
      }),
    }));
  const labels = new Map<string, number>();
  for (const { label } of changes) labels.set(label, (labels.get(label) ?? 0) + 1);
  for (const change of changes) {
    if (labels.get(change.label) !== 1) change.label += ` (${change.name})`;
  }
  const inner = !partial && tool === COMPOSIO_MULTI_EXECUTE_TOOL && phase.wording?.[0] !== "outside"
    ? composioInnerCalls(phase.arguments)
    : null;
  const batch = inner && inner.length === phase.actions?.length ? inner : null;
  const lines =
    phase.actions && phase.actions.length > 0
      ? phase.actions
      : describeGatedCall({ name: phase.server ?? "a connected app" }, tool, phase.arguments).actions;
  const reached = new Set<string>();

  const actions = lines.map((line, at): RequestedAction => {
    const call = batch ? batch[at] : at === 0 ? { slug: tool, arguments: fixed } : undefined;
    if (!call) return { line, fields: [], toUnknown: false };
    const reads = phase.wording?.[at] === "reads";
    const people = reads ? [] : recipients(call.arguments);
    for (const person of people) reached.add(hidden.write(person));
    return {
      line,
      fields: batch ? [] : fields.of(fixed, [], reads ? fieldsOfRead(call.slug) : undefined),
      toUnknown:
        !reads && nameWords(call.slug).some((word) => SENDS.test(word)) && people.length === 0 && !namesSomeone(call.arguments),
    };
  });
  const outside = phase.wording?.includes("outside") ?? false;
  return {
    actions,
    batchFields: batch ? fields.of(args, []) : [],
    ...(partial ? { changeFields: changes } : {}),
    ...(fields.readAt !== undefined ? { readAt: fields.readAt } : {}),
    reaches: [...reached],
    outsideName: outside ? (/“.*”/.exec(lines[0] ?? "")?.[0] ?? null) : null,
    code: hidden.first(),
  };
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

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
