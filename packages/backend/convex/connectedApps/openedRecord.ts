import { recordHttpsUrl } from "../appRecords/value";
import { connectedAppFor } from "./config";
import { isMcpAppMetaKey } from "./metaKey";

export type OpenedRecord = { serverId: string; endpoint: string; kind: string; id: string };

export function openedRecordMetadata(
  server: { id?: string; url: string },
  record: OpenedRecord | undefined,
): Record<string, { kind: string; id: string }> | undefined | null {
  if (!record || server.id !== record.serverId || recordHttpsUrl(server.url)?.href !== record.endpoint) return;
  const policy = connectedAppFor(record.endpoint)?.openedRecord;
  if (policy === undefined) return;
  if (!policy || typeof policy !== "object" || !("metaKey" in policy) || !isMcpAppMetaKey(policy.metaKey) ||
    !record.kind.trim() || !record.id.trim()) return null;
  return { [policy.metaKey]: { kind: record.kind, id: record.id } };
}

export const OPENED_RECORD_REFUSAL_CODE = "OPENED_RECORD_MISMATCH";
export const OPENED_RECORD_REFUSAL_REASON = "The app only allows changes to the record you opened. Nothing changed.";
export const OPENED_RECORD_REFUSAL_GUIDANCE =
  "Do not retry this change or make it another way, including with a different tool, connector or browser. Tell the user to open the record they want to change.";

export function isOpenedRecordRefusal(result: unknown): boolean {
  if (!result || typeof result !== "object" || !("isError" in result) || result.isError !== true) return false;
  if (!("content" in result) || !Array.isArray(result.content)) return false;
  const first = result.content[0] as { type?: unknown; text?: unknown } | null | undefined;
  if (first?.type !== "text" || typeof first.text !== "string" || first.text.length > 4096) return false;
  try {
    const refusal = JSON.parse(first.text);
    return refusal?.ok === false && refusal.kind === "different_record";
  } catch {
    return false;
  }
}
