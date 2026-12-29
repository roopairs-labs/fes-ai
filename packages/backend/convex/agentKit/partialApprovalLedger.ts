import { ConvexError } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { asObject, changeFields, MAX_APPROVAL_FIELDS, MAX_APPROVAL_SCHEMA_CHARS, projectChanges } from "./partialApproval";
import { partialApprovalFor } from "./partialApprovalConfig";
import { canonicalArguments } from "./policy";

export type PartialSnapshot = NonNullable<Doc<"agentApprovals">["partialApproval"]>;

export function partialSettingsChanged(url: string, tool: string, saved: PartialSnapshot) {
  try {
    const live = partialApprovalFor(url, tool);
    return live?.changes !== saved.changes || live.metaKey !== saved.metaKey || live.listMode !== saved.listMode;
  } catch {
    return true;
  }
}

export function samePartialApproval(a?: PartialSnapshot, b?: PartialSnapshot) {
  return a?.changes === b?.changes && a?.metaKey === b?.metaKey && a?.listMode === b?.listMode &&
    a?.inputSchema === b?.inputSchema;
}

export function partialSnapshotFor(
  url: string,
  tool: string,
  args: string,
  inputSchema: string | undefined,
): PartialSnapshot | undefined {
  const config = partialApprovalFor(url, tool);
  if (!config) return;
  const input = asObject(JSON.parse(args));
  if (!input) throw new ConvexError("This app's approval requires a JSON object.");
  if (!Object.hasOwn(input, config.changes)) return;
  const changeArgument = asObject(input[config.changes]);
  if (changeArgument && Object.keys(changeArgument).length === 0) return;
  const fields = changeFields(input, config.changes);
  if (!fields) {
    throw new ConvexError("This app's requested changes couldn’t be separated into fields. Ask for a simpler set of changes.");
  }
  if (config.listMode !== "positional-patch" && fields.some(({ name }) => name.includes("."))) {
    throw new ConvexError("This app hasn’t confirmed that its lists can be changed field by field. No list changes were sent.");
  }
  return {
    ...config,
    fields: fields.map(({ name }) => name),
    inputSchema: inputSchema && inputSchema.length <= MAX_APPROVAL_SCHEMA_CHARS ? inputSchema : "",
  };
}

export function selectPartialApproval(
  partial: PartialSnapshot,
  args: string,
  approvedFields: string[],
  schemaAccepts: (schema: string, input: unknown) => boolean,
): NonNullable<PartialSnapshot["selection"]> | { refused: string } {
  if (!approvedFields.length || approvedFields.length > MAX_APPROVAL_FIELDS ||
    new Set(approvedFields).size !== approvedFields.length ||
    approvedFields.some((field) => !partial.fields.includes(field))) {
    throw new ConvexError("Choose only changes shown on this card before approving.");
  }
  const input = asObject(JSON.parse(args));
  const fields = partial.fields.filter((name) => approvedFields.includes(name));
  const projected = input && projectChanges(input, partial.changes, fields);
  if (!projected) {
    return { refused: "These changes would leave a row with no fields. Ask again with the rows you want to update." };
  }
  if (!schemaAccepts(partial.inputSchema, projected)) {
    return { refused: "This app’s required fields or input rules don’t allow only these changes. Ask again for a request the app can accept." };
  }
  const canonical = canonicalArguments(JSON.stringify(projected));
  return canonical ? { fields, arguments: canonical } : {
    refused: "This selection couldn’t be verified. Ask again.",
  };
}
