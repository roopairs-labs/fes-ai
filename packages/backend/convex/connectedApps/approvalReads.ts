export type ApprovalReadId = string | number;
export type ApprovalReadScalar = string | number | boolean | null;
export const MAX_APPROVED_READ_VALUES = 8_000;

type Action = { path: string[]; value: string };
type WriteRule = { action: Action; id: string[]; changes: string[] };

export type ApprovalReadRule = {
  readTool: string;
  readAction: Action;
  readId: string[];
  recordId: string[];
  writes: Record<string, WriteRule>;
  fields: string[];
};

export type ApprovalWriteRequest = {
  id: ApprovalReadId;
  changesPath: string[];
  changes: Record<string, unknown>;
};

const MAX_RULES = 16;
const MAX_WRITES = 16;
const MAX_FIELDS = 32;
const MAX_PATH_DEPTH = 8;
const MAX_KEY_LENGTH = 80;
const MAX_TOOL_LENGTH = 128;
const MAX_ACTION_LENGTH = 200;
const MAX_ID_LENGTH = 200;
const SHORTENED = /(?:…|\.{3})\s*\(\d+\s+(?:chars|characters)(?: in all)?\)/i;

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownValue(object: unknown, key: string): unknown {
  if (!plainObject(object)) return undefined;
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function name(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value) &&
    value !== "prototype" && !Object.hasOwn(Object.prototype, value);
}

function readArray<T>(raw: unknown, max: number, parse: (entry: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) return undefined;
  const parsed: T[] = [];
  for (let index = 0; index < raw.length; index++) {
    const value = parse(Object.getOwnPropertyDescriptor(raw, index)?.value);
    if (value === undefined) return undefined;
    parsed.push(value);
  }
  return parsed;
}

const keys = (raw: unknown, max: number) =>
  readArray(raw, max, (entry) => name(entry, MAX_KEY_LENGTH) ? entry : undefined);

function action(raw: unknown): Action | undefined {
  const path = keys(ownValue(raw, "path"), MAX_PATH_DEPTH);
  const value = ownValue(raw, "value");
  return path && typeof value === "string" && value.length <= MAX_ACTION_LENGTH && value.trim() !== ""
    ? { path, value }
    : undefined;
}

function rule(raw: unknown): ApprovalReadRule | undefined {
  const readTool = ownValue(raw, "readTool");
  const readAction = action(ownValue(raw, "readAction"));
  const readId = keys(ownValue(raw, "readId"), MAX_PATH_DEPTH);
  const recordId = keys(ownValue(raw, "recordId"), MAX_PATH_DEPTH);
  const fields = keys(ownValue(raw, "fields"), MAX_FIELDS);
  const rawWrites = ownValue(raw, "writes");
  if (!name(readTool, MAX_TOOL_LENGTH) || !readAction || !readId || !recordId ||
    !fields || new Set(fields).size !== fields.length || !plainObject(rawWrites)) return undefined;

  const tools = Object.getOwnPropertyNames(rawWrites);
  if (tools.length === 0 || tools.length > MAX_WRITES) return undefined;
  const writes: Record<string, WriteRule> = {};
  for (const tool of tools) {
    if (!name(tool, MAX_TOOL_LENGTH)) return undefined;
    const write = ownValue(rawWrites, tool);
    const writeAction = action(ownValue(write, "action"));
    const id = keys(ownValue(write, "id"), MAX_PATH_DEPTH);
    const changes = keys(ownValue(write, "changes"), MAX_PATH_DEPTH);
    if (!writeAction || !id || !changes) return undefined;
    writes[tool] = { action: writeAction, id, changes };
  }
  return { readTool, readAction, readId, recordId, writes, fields };
}

function overlapping(a: Action, b: Action) {
  const shorter = a.path.length <= b.path.length ? a.path : b.path;
  const samePrefix = shorter.every((_, index) => a.path[index] === b.path[index]);
  if (!samePrefix) return true;
  return a.path.length === b.path.length && a.value === b.value;
}

export function parseApprovalReads(raw: unknown): ApprovalReadRule[] {
  const parsed = readArray(raw, MAX_RULES, rule);
  if (!parsed) return [];
  const reads = new Map<string, Action[]>();
  const writes = new Map<string, Action>();
  for (const { readTool, readAction, writes: tools } of parsed) {
    const actions = reads.get(readTool) ?? [];
    if (actions.some((other) => overlapping(other, readAction))) return [];
    reads.set(readTool, [...actions, readAction]);
    for (const [tool, { action }] of Object.entries(tools)) {
      if (writes.has(tool)) return [];
      writes.set(tool, action);
    }
  }
  for (const [tool, write] of writes) {
    if (reads.get(tool)?.some((read) => overlapping(read, write))) return [];
  }
  return parsed;
}

function at(object: unknown, path: string[]): unknown {
  return path.reduce<unknown>((value, key) => ownValue(value, key), object);
}

function recordId(value: unknown): ApprovalReadId | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : undefined;
  if (typeof value === "string" && value.length <= MAX_ID_LENGTH && value.trim() !== "") return value;
  return undefined;
}

function scalar(value: unknown): value is ApprovalReadScalar {
  return value === null || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "string";
}

function readScalarValues(object: unknown, fields: string[]): Record<string, ApprovalReadScalar> | undefined {
  const entries: [string, ApprovalReadScalar][] = [];
  let chars = 2;
  for (const key of fields) {
    if (!name(key, MAX_KEY_LENGTH)) continue;
    const value = ownValue(object, key);
    if (!scalar(value) || (typeof value === "string" && (value.length > MAX_APPROVED_READ_VALUES || SHORTENED.test(value)))) continue;
    const added = JSON.stringify(key).length + JSON.stringify(value).length + 2;
    if (chars + added > MAX_APPROVED_READ_VALUES) continue;
    chars += added;
    entries.push([key, value]);
    if (entries.length === MAX_FIELDS) break;
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function readRequest(rule: ApprovalReadRule, tool: string, args: unknown): ApprovalReadId | undefined {
  if (tool !== rule.readTool || at(args, rule.readAction.path) !== rule.readAction.value) return undefined;
  return recordId(at(args, rule.readId));
}

export function writeRequest(rule: ApprovalReadRule, tool: string, args: unknown): ApprovalWriteRequest | undefined {
  if (!Object.hasOwn(rule.writes, tool)) return undefined;
  const spec = rule.writes[tool]!;
  if (at(args, spec.action.path) !== spec.action.value) return undefined;
  const id = recordId(at(args, spec.id));
  const source = at(args, spec.changes);
  if (id === undefined || !plainObject(source)) return undefined;
  const changed = rule.fields.flatMap((field) => {
    const value = ownValue(source, field);
    return scalar(value) ? [[field, value] as const] : [];
  });
  return changed.length ? { id, changesPath: [...spec.changes], changes: Object.fromEntries(changed) } : undefined;
}

export function readRecordValues(
  rule: ApprovalReadRule,
  expectedId: ApprovalReadId,
  record: unknown,
): Record<string, ApprovalReadScalar> | undefined {
  const id = recordId(at(record, rule.recordId));
  if (id === undefined || !Object.is(id, expectedId) || (typeof id === "string" && SHORTENED.test(id))) return undefined;
  return readScalarValues(record, rule.fields);
}
