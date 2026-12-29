export const APPROVAL_CURRENT_VALUES_META = "fes.ai/approval-current-values";
export const MAX_CURRENT_VALUES_CHARS = 8_000;

export type ApprovalFieldPath = (string | number)[];
export type ApprovalCurrentValue = { path: ApprovalFieldPath; value: unknown };
export type ApprovalToolMeta = { approvalCurrentValues?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function approvalToolMeta(tool: unknown): ApprovalToolMeta {
  if (!isRecord(tool) || !isRecord(tool._meta) || !Object.hasOwn(tool._meta, APPROVAL_CURRENT_VALUES_META)) {
    return {};
  }
  return { approvalCurrentValues: tool._meta[APPROVAL_CURRENT_VALUES_META] };
}

function namesField(args: unknown, path: unknown): path is ApprovalFieldPath {
  if (!Array.isArray(path) || path.length === 0) return false;
  let value = args;
  for (const part of path) {
    if (Array.isArray(value) && Number.isSafeInteger(part) && part >= 0 && part < value.length) {
      value = value[part];
    } else if (isRecord(value) && typeof part === "string" && Object.hasOwn(value, part)) {
      value = value[part];
    } else {
      return false;
    }
  }
  return true;
}

export function currentValuesForCall(
  metadata: unknown,
  args: string,
  canonicalize: (raw: string) => string | null,
): string | undefined {
  if (
    !isRecord(metadata) ||
    typeof metadata.arguments !== "string" ||
    metadata.arguments.length > MAX_CURRENT_VALUES_CHARS ||
    !Array.isArray(metadata.values) ||
    canonicalize(metadata.arguments) !== args
  ) {
    return undefined;
  }
  const requested: unknown = JSON.parse(args);
  const fields = new Map<string, ApprovalCurrentValue>();
  for (const entry of metadata.values) {
    if (!isRecord(entry) || !Object.hasOwn(entry, "value") || !namesField(requested, entry.path)) continue;
    const key = JSON.stringify(entry.path);
    if (fields.has(key)) return undefined;
    fields.set(key, { path: entry.path, value: entry.value });
  }
  if (fields.size === 0) return undefined;
  const stable = [...fields.keys()].sort().map((key) => fields.get(key));
  return canonicalize(JSON.stringify(stable)) ?? undefined;
}
