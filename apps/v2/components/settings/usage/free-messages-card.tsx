"use client";

import { FreeMessagesMeter } from "@/components/free-messages-meter";
import { useKeyTrouble } from "@/lib/key-trouble";
import { useFreeTierStatus } from "@/lib/use-free-tier";
import { SettingsCard } from "../settings-rows";
import { MeterCardSkeleton } from "./meter-card-skeleton";

const BODY = "text-[13px]/[18px] text-muted-foreground";

function Statement({ title, body }: { title: string; body: string }) {
  return (
    <>
      <span className="text-sm font-medium">{title}</span>
      <p className={`mt-1 ${BODY}`}>{body}</p>
    </>
  );
}

/* What someone gets while FES AI sells no plans: today's free messages, or
   no daily limit on their own OpenRouter key. */
export function FreeMessagesCard() {
  const { data: status, failed } = useFreeTierStatus();
  const keyTrouble = useKeyTrouble();
  if ((!status && !failed) || keyTrouble === undefined)
    return <MeterCardSkeleton />;

  return (
    <SettingsCard>
      <div className="p-4">
        {!status ? (
          <Statement
            title="Free messages"
            body="Couldn't load today's count. Refresh the page to try again."
          />
        ) : status.active && status.dailyLimit > 0 ? (
          <>
            <FreeMessagesMeter freeTier={status} />
            <p className={`mt-3 border-t border-border pt-3 ${BODY}`}>
              {status.members > 1 &&
                `Each person on your team adds ${status.dailyLimit / status.members} a day. `}
              {keyTrouble ? `${keyTrouble}, so every` : "Every"} reply runs on
              one fast model. To use any model with no daily limit from FES AI,{" "}
              {keyTrouble ? "check your key" : "add your own OpenRouter key"} in
              Settings &gt; Models.
            </p>
          </>
        ) : (
          <Statement
            title="Your own OpenRouter key"
            body="Replies run on the key you add in Settings > Models. There's no daily limit from FES AI, and OpenRouter charges you for them."
          />
        )}
      </div>
    </SettingsCard>
  );
}
