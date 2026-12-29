"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconLogin2 } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { useCustomer } from "@/lib/billing";
import { useBillingState } from "@/lib/deployment-features";
import { useRecentUsage } from "@/lib/usage-data";
import { BillingReadNotice } from "../billing-read-notice";
import { SettingsCard, SettingsHeader, SettingsRow } from "../settings-rows";
import { FreeMessagesCard } from "./free-messages-card";
import { MeterCardSkeleton } from "./meter-card-skeleton";
import { ModelMixCard } from "./model-mix-card";
import { UsagePoolCard } from "./usage-pool-card";
import { UsageTable } from "./usage-table";
import { UsageTrendCard } from "./usage-trend-card";

const HEADER = (
  <SettingsHeader
    title="Usage"
    description="What you've used and what's left."
  />
);

/* The usage tab: the model mix donut on the left, what's left on the right
   (today's free messages, or a plan's pool and its forecast), and the full
   request ledger underneath. */
/* recentUsage returns a bounded window of the newest line items (it never
   scans a whole history), so the charts and ledger say so rather than
   reading as all-time totals. */
const USAGE_WINDOW = 200;

export function UsageSection() {
  const { user, isLoaded } = useUser();
  const rows = useRecentUsage(USAGE_WINDOW);
  const [authOpen, setAuthOpen] = useState(false);
  const billing = useBillingState();
  const { error, refetch } = useCustomer();

  if (isLoaded && !user) {
    return (
      <>
        {HEADER}
        <SettingsCard>
          <SettingsRow
            icon={IconLogin2}
            title="You're signed out"
            description="Sign in to see your usage."
            control={
              <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                Sign in
              </Button>
            }
          />
        </SettingsCard>
        <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
      </>
    );
  }

  return (
    <>
      {HEADER}
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 md:grid-cols-2">
          <ModelMixCard rows={rows} billed={billing === "on"} />
          {/* What's left leads on a phone, where the columns stack. */}
          <div className="order-first flex flex-col gap-4 md:order-none">
            {billing === "on" ? (
              error ? (
                <BillingReadNotice
                  message="We couldn't load your usage balance."
                  onRetry={() => void refetch().catch(() => null)}
                />
              ) : (
                <>
                  <UsagePoolCard />
                  <UsageTrendCard rows={rows} />
                </>
              )
            ) : billing === "off" ? (
              <FreeMessagesCard />
            ) : (
              <MeterCardSkeleton />
            )}
          </div>
        </div>
        <UsageTable rows={rows} billed={billing === "on"} />
        <p className="px-1 text-[12.5px] text-muted-foreground">
          The charts and request list cover up to your {USAGE_WINDOW} most
          recent requests, not your full history.
          {billing === "on" &&
            " Funding shows confirmed deductions for the latest attempt, not provider costs. Some older requests have no funding record."}
        </p>
      </div>
    </>
  );
}
