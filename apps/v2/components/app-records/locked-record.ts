"use client";

import type { AppRecord, StoredAppRecord } from "@whirl/backend/convex/appRecords/value";
import { normalizeRecordDetails, recordHttpsUrl } from "@whirl/backend/convex/appRecords/value";
import { open, seal } from "@/lib/locked/crypto";

type VisibleRecord = { kind: "record"; value: AppRecord } | Pick<Extract<StoredAppRecord, { kind: "sealed" }>, "kind" | "value">;

export async function sealAttachedRecord(key: CryptoKey, record: VisibleRecord | null) {
  if (!record) return {};
  if (record.kind !== "record") throw new Error("This chat is already locked.");
  const opening = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const sealed = await seal(key, JSON.stringify({ opening, record: record.value }));
  return { sealedAppRecord: { sealed, opening } };
}

export async function openAttachedRecord(key: CryptoKey, sealed: string) {
  try {
    const payload = JSON.parse(await open(key, sealed)) as { opening: string; record: AppRecord };
    const details = normalizeRecordDetails(payload.record);
    const endpoint = typeof payload.record.endpoint === "string" ? recordHttpsUrl(payload.record.endpoint) : null;
    if (!details || !endpoint || typeof payload.record.serverId !== "string" || !/^[\da-f]{32}$/.test(payload.opening)) {
      throw new Error();
    }
    return {
      openedAppRecord: {
        sealed,
        opening: payload.opening,
        value: { serverId: payload.record.serverId, endpoint: endpoint.href, ...details },
      },
    };
  } catch {
    throw new Error("The attached record couldn't be opened. The chat is still locked.");
  }
}
