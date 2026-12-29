import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { sha256Hex } from "../agentKit/binding";
import { appRecordValue, type AppRecord } from "./value";

export const sealedAppRecordArg = v.optional(v.object({
  sealed: v.string(),
  opening: v.string(),
}));
export const openedAppRecordArg = v.optional(v.object({
  sealed: v.string(),
  opening: v.string(),
  value: appRecordValue,
}));

type RecordFields = Pick<Doc<"threads">, "appRecord">;

function commitment(record: AppRecord, opening: string) {
  const { serverId, endpoint, kind, id, label, url } = record;
  return sha256Hex(JSON.stringify(["app-record", opening, serverId, endpoint, kind, id, label, url]));
}

const validOpening = (opening: string) => /^[\da-f]{32}$/.test(opening);

export async function sealAppRecordPatch(
  thread: RecordFields,
  input: Infer<typeof sealedAppRecordArg>,
): Promise<RecordFields> {
  if (!thread.appRecord && !input) return {};
  if (
    thread.appRecord?.kind !== "record" || !input ||
    !validOpening(input.opening) || input.sealed.length > 8192 ||
    !/^wlk1\.[\w-]{16}\.[\w-]{23,}$/.test(input.sealed)
  ) {
    throw new ConvexError("The attached record couldn't be sealed. Reload this chat and try again.");
  }
  return {
    appRecord: {
      kind: "sealed",
      value: input.sealed,
      commitment: await commitment(thread.appRecord.value, input.opening),
    },
  };
}

export async function openAppRecordPatch(
  thread: RecordFields,
  opened: Infer<typeof openedAppRecordArg>,
): Promise<RecordFields> {
  if (!thread.appRecord && opened === undefined) return {};
  if (
    !opened || !validOpening(opened.opening) || thread.appRecord?.kind !== "sealed" ||
    thread.appRecord.value !== opened.sealed ||
    thread.appRecord.commitment !== await commitment(opened.value, opened.opening)
  ) {
    throw new ConvexError("The attached record couldn't be opened. Reload this chat and try again.");
  }
  return { appRecord: { kind: "record", value: opened.value } };
}
