export type PartialApprovalConfig = { changes: string; metaKey?: string; listMode?: "positional-patch" };
export type PartialApprovalCard = {
  changes: string;
  fields: string[];
  approved?: string[];
  confirmed?: string[];
};

type Entry = { path: (string | number)[]; value: unknown };
type Changes = Record<string, unknown> | Record<string, unknown>[];
export type ChangeField = { name: string; entries: Entry[] };

const FIELD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,199}$/;
export const MAX_APPROVAL_FIELDS = 200;
export const MAX_APPROVAL_SCHEMA_CHARS = 16_000;
export const UNEXPECTED_CHANGES =
  "The app returned an unexpected change report. Check the connected app before trying again.";

export const asObject = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

export function isFieldName(name: unknown): name is string {
  return typeof name === "string" && FIELD_NAME.test(name) &&
    !["__proto__", "constructor", "prototype"].includes(name);
}

export function changeFields(input: unknown, changes: string): ChangeField[] | null {
  const args = asObject(input);
  if (!args || !Object.hasOwn(args, changes)) return null;
  const fields = new Map<string, Entry[]>();
  const add = (name: string, path: Entry["path"], value: unknown) => {
    const entries = fields.get(name);
    if (entries) entries.push({ path, value });
    else fields.set(name, [{ path, value }]);
  };
  function rows(value: unknown[], list: string, path: Entry["path"]) {
    return value.length > 0 && value.every((item, index) => {
      const row = asObject(item);
      if (!row) return false;
      const entries = Object.entries(row);
      if (!entries.length || !entries.every(([field, entry]) =>
        isFieldName(field) && `${list}.${field}`.length <= 200 && !hasRecordList(entry))) return false;
      for (const [field, entry] of entries) add(`${list}.${field}`, [...path, index, field], entry);
      return true;
    });
  }
  const proposed = args[changes];
  if (Array.isArray(proposed)) {
    if (!rows(proposed, changes, [changes])) return null;
  } else {
    const group = asObject(proposed);
    if (!group) return null;
    for (const [field, value] of Object.entries(group)) {
      if (!isFieldName(field)) return null;
      if (Array.isArray(value) && value.some((item) => asObject(item))) {
        if (!rows(value, field, [changes, field])) return null;
      } else {
        if (hasRecordList(value)) return null;
        add(field, [changes, field], value);
      }
    }
  }
  if (fields.size === 0 || fields.size > MAX_APPROVAL_FIELDS) return null;
  return Array.from(fields, ([name, entries]) => ({ name, entries }));
}

function hasRecordList(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (Array.isArray(value)) return value.some((item) => Boolean(asObject(item)) || hasRecordList(item, depth + 1));
  return Object.values(asObject(value) ?? {}).some((child) => hasRecordList(child, depth + 1));
}

export function projectChanges(
  args: Record<string, unknown>,
  changes: string,
  selected: string[],
): Record<string, unknown> | null {
  const fields = changeFields(args, changes);
  const names = new Set(selected);
  if (!fields || !names.size || names.size !== selected.length ||
    selected.some((name) => !fields.some((field) => field.name === name))) return null;
  const original = args[changes] as Changes;
  const selectedRows = (rows: Record<string, unknown>[], list: string) =>
    rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => names.has(`${list}.${key}`))));
  let projected: Changes;
  if (Array.isArray(original)) {
    projected = selectedRows(original, changes);
    if (projected.some((row) => Object.keys(row).length === 0)) return null;
  } else {
    const entries: [string, unknown][] = [];
    for (const [key, value] of Object.entries(original)) {
      if (names.has(key)) entries.push([key, value]);
      else if (Array.isArray(value) && selected.some((name) => name.startsWith(`${key}.`))) {
        const rows = selectedRows(value, key);
        if (rows.some((row) => Object.keys(row).length === 0)) return null;
        entries.push([key, rows]);
      }
    }
    projected = Object.fromEntries(entries);
  }
  return { ...args, [changes]: projected };
}
