import type {
  ApprovalCurrentValue,
  ApprovalFieldPath,
} from "@whirl/backend/convex/agentKit/approvalCurrentValues";
import { nameWords } from "@whirl/backend/convex/agentKit/plainWords";

import { firstLines, inReadingOrder, parsed, says } from "@/lib/approval-details";

export type FieldValue =
  | { shown: string; scroll?: true }
  | { items: RequestField[] }
  | { fields: RequestField[] };
export type RequestField = { label: string; trail?: string; value: FieldValue; current?: FieldValue };

const INDENT_LEVELS = 3;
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

export const isGroup = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const wordsOf = (name: string) => nameWords(name).map((word) => word.replace(/\d+$/, ""));

export function ordered(args: Record<string, unknown>): [string, unknown][] {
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

function labelOf(name: string | number, write: (value: string) => string): string {
  if (typeof name === "number") return `Item ${name + 1}`;
  if (Object.hasOwn(LABELS, name)) return LABELS[name]!;
  if (!name.trim()) return `Field ${JSON.stringify(name)}`;
  if (!/^[\w .-]+$/.test(name)) return write(name);
  const label = nameWords(name).join(" ") || name;
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

function entries(value: unknown): [string | number, unknown][] {
  if (isGroup(value)) return ordered(value);
  return Array.isArray(value) ? value.map((item, index) => [index, item]) : [];
}

function currentByPath(raw?: string) {
  const decoded = raw ? parsed(raw) : null;
  const fields = new Map<string, unknown>();
  const readAt = isGroup(decoded) ? decoded.readAt : undefined;
  if (isGroup(decoded) && typeof readAt === "number" && Number.isFinite(readAt) &&
    readAt > 0 && readAt < 8.64e15 && Array.isArray(decoded.fields)) {
    for (const entry of decoded.fields as ApprovalCurrentValue[]) {
      if (entry && Array.isArray(entry.path)) fields.set(JSON.stringify(entry.path), entry.value);
    }
    if (fields.size) return { fields, readAt };
  }
  return { fields, readAt: undefined };
}

export function requestFields(write: (value: string) => string, currentValues?: string) {
  const { fields: current, readAt } = currentByPath(currentValues);
  const text = (raw: string): FieldValue => {
    const shown = write(raw.replace(/[\0-\x08\x0B-\x1F]/g, (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ));
    return { shown, ...(firstLines(shown) || shown.split("\n", 9).length === 9 ? { scroll: true as const } : {}) };
  };

  function field(label: string, value: unknown, path: ApprovalFieldPath, depth = 0, prior: ReadonlyMap<string, unknown> = current): RequestField {
    const key = JSON.stringify(path);
    return {
      label,
      value: describe(value, path, depth, prior),
      ...(prior.has(key) ? { current: describe(prior.get(key), path, depth, new Map()) } : {}),
    };
  }

  function group(args: Record<string, unknown>, path: ApprovalFieldPath, depth: number, prior: ReadonlyMap<string, unknown> = current, labels?: Readonly<Record<string, string>>) {
    const named = ordered(args).map(([name, value]) =>
      [name, value, labels && Object.hasOwn(labels, name) ? labels[name]! : labelOf(name, write)] as const,
    );
    const counts = new Map<string, number>();
    for (const [, , label] of named) counts.set(label, (counts.get(label) ?? 0) + 1);
    return named.map(([name, value, label]) =>
      field(counts.get(label) === 1 ? label : `${label} (${write(name)})`, value, [...path, name], depth, prior),
    );
  }

  function describe(value: unknown, path: ApprovalFieldPath, depth: number, prior: ReadonlyMap<string, unknown>): FieldValue {
    if (value === undefined || value === "") return { shown: "Empty text" };
    if (value === null) return { shown: "Null" };
    if (typeof value === "boolean") return { shown: value ? "Yes" : "No" };
    if (typeof value !== "object") return text(String(value));
    const children = entries(value);
    if (children.length === 0) return { shown: Array.isArray(value) ? "Empty list" : "Empty group" };
    if (depth < INDENT_LEVELS) {
      return Array.isArray(value)
        ? { items: children.map(([name, item]) => field(labelOf(name, write), item, [...path, name], depth + 1, prior)) }
        : { fields: group(value as Record<string, unknown>, path, depth + 1, prior) };
    }

    const fields: RequestField[] = [];
    const pending = children.map(([name, item]) => ({ path: [name], value: item })).reverse();
    while (pending.length > 0) {
      const next = pending.pop()!;
      const fullPath = [...path, ...next.path];
      const nested = entries(next.value);
      if (nested.length && !prior.has(JSON.stringify(fullPath))) {
        for (let index = nested.length - 1; index >= 0; index--) {
          const [name, item] = nested[index]!;
          pending.push({ path: [...next.path, name], value: item });
        }
        continue;
      }
      fields.push({
        ...field(labelOf(next.path.at(-1)!, write), next.value, fullPath, depth, prior),
        trail: next.path.slice(0, -1).map((name) => labelOf(name, write)).join(" › ") || undefined,
      });
    }
    return { fields };
  }

  return {
    of: (args: unknown, path: ApprovalFieldPath, labels?: Readonly<Record<string, string>>) =>
      isGroup(args) ? group(args, path, 0, current, labels) : [field("Request", args, path)],
    field,
    label: (name: string | number) => labelOf(name, write),
    readAt,
  };
}
