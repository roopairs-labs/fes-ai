import { v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";

const recordFields = {
  kind: v.string(),
  id: v.string(),
  label: v.string(),
  url: v.string(),
};

export const appRecordValue = v.object({
  serverId: v.id("mcpServers"),
  endpoint: v.string(),
  ...recordFields,
});

export const appRecordInput = v.object({
  endpoint: v.string(),
  ...recordFields,
});

const storedAppRecord = v.union(
  v.object({ kind: v.literal("record"), value: appRecordValue }),
  v.object({ kind: v.literal("sealed"), value: v.string(), commitment: v.string() }),
);

export const threadAppRecordFields = { appRecord: v.optional(storedAppRecord) };
export const messageAppRecordFields = { appRecordThreadId: v.optional(v.id("threads")) };

export function recordPageOf(thread: Pick<Doc<"threads">, "_id" | "appRecord">) {
  return thread.appRecord ? thread._id : undefined;
}

export type AppRecord = Infer<typeof appRecordValue>;
export type AppRecordDetails = Omit<AppRecord, "serverId" | "endpoint">;
export type AppRecordInput = Infer<typeof appRecordInput>;
export type StoredAppRecord = Infer<typeof storedAppRecord>;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const MAX_URL = 2048;

export function recordHttpsUrl(value: string): URL | null {
  if (value.length > MAX_URL || !/^https:\/\//i.test(value) || value.includes("\\") || CONTROL.test(value)) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && url.href.length <= MAX_URL ? url : null;
  } catch {
    return null;
  }
}

export function normalizeRecordDetails({
  kind, id, label, url: rawUrl,
}: AppRecordDetails): AppRecordDetails | null {
  if (
    !/^[a-z][a-z\d_-]{0,39}$/i.test(kind) ||
    !/^[a-z\d][a-z\d._:@/-]{0,127}$/i.test(id) ||
    label.length > 100 || !label.trim() || CONTROL.test(label)
  ) {
    return null;
  }
  const url = recordHttpsUrl(rawUrl);
  return url ? { kind, id, label: label.trim(), url: url.href } : null;
}
