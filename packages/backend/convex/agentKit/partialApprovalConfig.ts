import { ConvexError } from "convex/values";

import { connectedAppFor } from "../connectedApps/config";
import { isMcpAppMetaKey } from "../connectedApps/metaKey";
import { asObject, isFieldName, type PartialApprovalConfig } from "./partialApproval";

export function partialApprovalFor(url: string, tool: string): PartialApprovalConfig | undefined {
  const tools = asObject(connectedAppFor(url)?.partialApprovals);
  if (!tools || !Object.hasOwn(tools, tool)) return undefined;
  const configured = asObject(tools[tool]);
  const changes = configured?.changes;
  const metaKey = configured?.metaKey;
  const listMode = configured?.listMode;
  if (!isFieldName(changes) || (metaKey !== undefined && !isMcpAppMetaKey(metaKey)) ||
    (listMode !== undefined && listMode !== "positional-patch")) {
    throw new ConvexError("This app's field approval settings are invalid. Ask your app administrator to check them.");
  }
  return {
    changes,
    ...(metaKey === undefined ? {} : { metaKey }),
    ...(listMode === undefined ? {} : { listMode }),
  };
}
