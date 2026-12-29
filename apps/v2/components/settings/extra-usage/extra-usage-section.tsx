"use client";

import { useEffect, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconCoinFilled, IconLogin2 } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCustomer } from "@/lib/billing";
import { CREDITS_NAME } from "@/lib/credits-name";
import { useBillingState } from "@/lib/deployment-features";
import { readExtraUsage } from "@/lib/extra-usage";
import { NO_PAID_PLANS } from "@/lib/free-tier";
import { formatUsd } from "@/lib/money";
import { useRecentUsage } from "@/lib/usage-data";
import { UsageMeter } from "../../usage-meter";
import { SettingsCard, SettingsHeader, SettingsRow } from "../settings-rows";
import { ExtraUsageActivity } from "./extra-usage-activity";
import { CreditsCheckoutReturn } from "./credits-checkout-return";
import { TopUpCard } from "./topup-card";

/* The extra-usage tab, ported from v1's settings modal: balance at the top,
   the top-up flow, and the ledger of requests the bucket has covered. */
export function ExtraUsageSection() {
  const billing = useBillingState();
  const { user, isLoaded } = useUser();
  const { customer, isLoading, error, refetch } = useCustomer();
  const rows = useRecentUsage(200);
  const [authOpen, setAuthOpen] = useState(false);
  const [returnedFromCheckout, setReturnedFromCheckout] = useState(false);

  useEffect(() => {
    setReturnedFromCheckout(new URLSearchParams(window.location.search).get("checkout") === "credits");
  }, []);

  const header = (
    <SettingsHeader
      title="Credits"
      description={`Purchase ${CREDITS_NAME} for when your plan’s included usage runs out.`}
    />
  );

  /* Signed in + no customer yet = Autumn still loading, not a free plan.
     With billing off it never answers, so nothing waits for it. */
  const loading =
    !isLoaded ||
    billing === "unknown" ||
    (billing === "on" && !customer && isLoading && !error);
  if (loading) {
    return (
      <>
        {header}
        <SettingsCard>
          <div className="p-4">
            <span role="status" className="text-sm text-muted-foreground">Loading your credit balance…</span>
            <Skeleton className="mt-3 h-7 w-28" />
            <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
          </div>
        </SettingsCard>
      </>
    );
  }

  if (!user) {
    return (
      <>
        {header}
        <SettingsCard>
          <SettingsRow
            icon={IconLogin2}
            title="You're signed out"
            description="Sign in to see or buy credits."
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

  if (billing === "off") {
    return (
      <>
        {header}
        <SettingsCard>
          <SettingsRow
            icon={IconCoinFilled}
            title="Nothing to top up"
            description={NO_PAID_PLANS}
          />
        </SettingsCard>
      </>
    );
  }

  if (error || !customer) {
    return (
      <>
        {header}
        <SettingsCard>
          <SettingsRow
            icon={IconCoinFilled}
            title="We couldn’t load your credit balance."
            description="Try again before opening checkout."
            control={<Button variant="secondary" onClick={() => void refetch().catch(() => null)}>Try again</Button>}
          />
        </SettingsCard>
      </>
    );
  }

  const extra = readExtraUsage(customer);

  if (extra.unlimited) {
    return (
      <>
        {header}
        <SettingsCard>
          <SettingsRow
            icon={IconCoinFilled}
            title="Your plan is unlimited"
            description="There's no usage limit, so there's nothing extra to buy."
          />
        </SettingsCard>
      </>
    );
  }

  if (!extra.isPaid) {
    return (
      <>
        {header}
        <SettingsCard>
          <SettingsRow
            icon={IconCoinFilled}
            title="Available on paid plans"
            description="Choose a plan first. Then you can add a balance here that never expires."
          />
        </SettingsCard>
      </>
    );
  }

  const meterPct =
    extra.included > 0 ? (extra.balance / extra.included) * 100 : 0;

  return (
    <>
      {header}
      <div className="flex flex-col gap-4">
        {returnedFromCheckout && <CreditsCheckoutReturn buyer={user.id} refetch={refetch} />}
        <SettingsCard>
          <div className="p-4">
            <span className="text-sm font-medium">Balance</span>
            <div className="mt-2 text-2xl/8 font-semibold tabular-nums tracking-tight">
              {formatUsd(extra.balance)}
            </div>
            {extra.included > 0 ? (
              <>
                <UsageMeter remainingPct={meterPct} className="mt-3" />
                <p className="mt-2 text-[13px]/[18px] text-muted-foreground">
                  {formatUsd(extra.used)} spent of {formatUsd(extra.included)}{" "}
                  added all-time. It never expires.
                </p>
                {extra.balance === 0 && (
                  <p className="mt-2 text-sm text-muted-foreground">You’re out of credits. Add more if you need them.</p>
                )}
              </>
            ) : (
              <p className="mt-1 text-[13px]/[18px] text-muted-foreground">
                No balance yet. Add some below.
              </p>
            )}
          </div>
        </SettingsCard>

        <TopUpCard buyer={user.id} granted={extra.included} />

        <ExtraUsageActivity rows={rows} />
      </div>
    </>
  );
}
