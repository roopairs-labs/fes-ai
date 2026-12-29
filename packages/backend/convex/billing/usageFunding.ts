import { v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";

export const personalUsageSource = v.union(v.literal("plan"), v.literal("key"));

export const usageAssistantAttempt = v.union(
  v.object({ kind: v.literal("standard"), id: v.string() }),
  v.object({ kind: v.literal("locked"), id: v.union(v.string(), v.null()) }),
);
export type UsageAssistantAttempt = Infer<typeof usageAssistantAttempt>;

export function isUsageAttempt(
  message: Pick<Doc<"messages">, "streamId" | "lockedAttemptId">,
  attempt: UsageAssistantAttempt | undefined,
) {
  if (!attempt || attempt.id === null) return false;
  return attempt.kind === "locked"
    ? message.streamId === undefined && message.lockedAttemptId === attempt.id
    : message.streamId === attempt.id;
}

export const resetUsageFunding = {
  personalUsageSource: undefined,
  includedUsageCost: undefined,
  extraUsageCost: undefined,
  freeUsageUnits: undefined,
};
