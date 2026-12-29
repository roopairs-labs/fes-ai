import { connectedAppFor } from "../connectedApps/config";
import { isMcpAppMetaKey } from "../connectedApps/metaKey";
import { asObject, isFieldName, type PartialApprovalConfig } from "./partialApproval";
import { readSingleRecordScope, type SingleRecordScope } from "./partialApprovalScope";

type Rule =
  | { kind: "invalid" }
  | { kind: "legacy"; config: PartialApprovalConfig }
  | { kind: "singleRecord"; config: PartialApprovalConfig; scope: SingleRecordScope };

export function partialApprovalFor(url: string, tool: string): Rule | undefined {
  const raw = connectedAppFor(url)?.partialApprovals;
  if (raw === undefined) return;
  const tools = asObject(raw);
  if (!tools) return { kind: "invalid" };
  if (!Object.hasOwn(tools, tool)) return;
  const outer = asObject(tools[tool]);
  if (!outer) return { kind: "invalid" };
  if (Object.hasOwn(outer, "singleRecord")) {
    const entry = asObject(outer.singleRecord);
    if (Object.keys(outer).length !== 1 || !entry || Object.keys(entry).some((key) =>
      !["changes", "metaKey", "fixed", "recordId", "fields"].includes(key))) return { kind: "invalid" };
    const config = readConfig(entry);
    const scope = config && readSingleRecordScope(entry, config.changes);
    return config && scope ? { kind: "singleRecord", config, scope } : { kind: "invalid" };
  }
  if (Object.keys(outer).some((key) => !["changes", "metaKey", "listMode"].includes(key))) {
    return { kind: "invalid" };
  }
  const config = readConfig(outer);
  return config ? { kind: "legacy", config } : { kind: "invalid" };
}

function readConfig({ changes, metaKey, listMode }: Record<string, unknown>): PartialApprovalConfig | undefined {
  if (!isFieldName(changes) || (metaKey !== undefined && !isMcpAppMetaKey(metaKey)) ||
    (listMode !== undefined && listMode !== "positional-patch")) return;
  return {
    changes,
    ...(metaKey === undefined ? {} : { metaKey }),
    ...(listMode === undefined ? {} : { listMode }),
  };
}
