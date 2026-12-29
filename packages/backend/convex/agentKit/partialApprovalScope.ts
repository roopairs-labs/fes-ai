import { asObject, isFieldName, MAX_APPROVAL_FIELDS } from "./partialApproval";

type Scalar = string | number | boolean | null;

export type SingleRecordScope = {
  fixed: Record<string, Scalar>;
  recordId: string[];
  fields: string[] | "scalars";
};

function isScalar(value: unknown): value is Scalar {
  return value === null || typeof value === "string" || typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value));
}

export function readSingleRecordScope(
  entry: Record<string, unknown>,
  changes: string,
): SingleRecordScope | undefined {
  const { recordId, fields } = entry;
  const fixed = asObject(entry.fixed);
  if (!fixed || !Array.isArray(recordId) || !recordId.length || recordId.length > 8 ||
    !recordId.every(isFieldName) || recordId[0] === changes || Object.hasOwn(fixed, recordId[0])) return;
  const entries = Object.entries(fixed);
  if (!entries.length || entries.length > MAX_APPROVAL_FIELDS || !entries.every(
    (entry): entry is [string, Scalar] => {
      const [name, value] = entry;
      return name !== changes && isFieldName(name) && isScalar(value) &&
        (typeof value !== "string" || value.length <= 200);
    },
  )) return;
  if (fields !== "scalars" && (!Array.isArray(fields) || !fields.length || fields.length > MAX_APPROVAL_FIELDS ||
    new Set(fields).size !== fields.length || !fields.every(isFieldName))) return;
  return {
    fixed: Object.fromEntries(entries),
    recordId,
    fields: fields === "scalars" ? fields : [...fields].sort(),
  };
}

export function matchesSingleRecord(
  args: Record<string, unknown>,
  changes: string,
  scope: SingleRecordScope,
): boolean {
  const [root, ...path] = scope.recordId;
  const fixed = Object.entries(scope.fixed);
  if (Object.keys(args).length !== fixed.length + 2 || !Object.hasOwn(args, root) ||
    fixed.some(([name, value]) => !Object.hasOwn(args, name) || args[name] !== value)) return false;
  let id: unknown = args[root];
  for (const key of path) {
    const branch = asObject(id);
    if (!branch || Object.keys(branch).length !== 1 || !Object.hasOwn(branch, key)) return false;
    id = branch[key];
  }
  if (!(typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id)) &&
    !(typeof id === "number" && Number.isSafeInteger(id) && id > 0)) return false;
  const body = Object.hasOwn(args, changes) ? asObject(args[changes]) : undefined;
  if (!body) return false;
  const fields = Object.entries(body);
  return fields.length > 0 && fields.length <= MAX_APPROVAL_FIELDS && fields.every(([field, value]) =>
    isFieldName(field) && isScalar(value) && (scope.fields === "scalars" || scope.fields.includes(field)));
}
