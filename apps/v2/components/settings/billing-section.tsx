"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconArrowUpRight, IconLogin2 } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { UpgradeDialog } from "@/components/pricing/upgrade-dialog";
import { useCustomer } from "@/lib/billing";
import { BILLING_LOADING } from "@/lib/billing-loading";
import { billingAnswer, UnconfirmedError } from "@/lib/billing-answer";
import { useBillingState } from "@/lib/deployment-features";
import { NO_PAID_PLANS } from "@/lib/free-tier";
import { findActivePlanProduct, type PlanId } from "@/lib/plan";
import { showToast } from "@/lib/toasts";
import { ConfirmDialog } from "../confirm-dialog";
import { PlanBadge } from "../plan-badge";
import { BillingReadNotice } from "./billing-read-notice";
import { SettingsCard, SettingsHeader, SettingsRow } from "./settings-rows";
import { UsageCard } from "./usage-card";
import { FreeMessagesCard } from "./usage/free-messages-card";
import { useCheckoutConfirmation } from "./use-checkout-confirmation";

const dateLabel = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

/* Nothing to manage while the deployment sells no plans. */
function NoPlans() {
  return (
    <div className="flex flex-col gap-4">
      <SettingsCard>
        <div className="p-4">
          <div className="text-sm font-medium">Current plan</div>
          <div className="mt-2 text-lg/6 font-semibold tracking-tight">Free</div>
          <p className="mt-1.5 text-[13px]/[18px] text-muted-foreground">
            {NO_PAID_PLANS}
          </p>
        </div>
      </SettingsCard>
      <FreeMessagesCard />
    </div>
  );
}

export function BillingSection() {
  const billing = useBillingState();
  const { user, isLoaded } = useUser();
  const { buyer, workspace, customer, openBillingPortal, cancel, refetch, isLoading, error } =
    useCustomer();
  const canManage = workspace?.canManage === true;
  const confirmation = useCheckoutConfirmation(canManage ? buyer : null, customer, refetch);
  const [busy, setBusy] = useState<"portal" | "cancel" | null>(null);
  const [cancelFor, setCancelFor] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [upgradeFor, setUpgradeFor] = useState<string | null>(null);

  const activeProduct = findActivePlanProduct(customer);
  const isPaid = !!activeProduct;
  const scheduledCancel = !!activeProduct?.canceled_at;
  const periodEnd = activeProduct?.current_period_end ?? null;
  const trialEnd = activeProduct?.trial_ends_at ?? null;
  const status = activeProduct?.status;

  const statusLabel = scheduledCancel
    ? "Canceling"
    : status === "trialing"
      ? "Trial"
      : status === "past_due"
        ? "Past due"
        : "Active";

  const planSubline =
    scheduledCancel && periodEnd
      ? `Ends ${dateLabel(periodEnd)}`
      : trialEnd
        ? `Trial ends ${dateLabel(trialEnd)}`
        : isPaid && periodEnd
          ? `Renews ${dateLabel(periodEnd)}`
          : !isPaid
            ? "You're on the free plan."
            : null;

  const openPortal = async () => {
    if (!canManage) return;
    setBusy("portal");
    try {
      const res = await openBillingPortal();
      const url = (res as { data?: { url?: string | null } })?.data?.url;
      if (url) window.location.href = url;
      else showToast("Couldn't open the billing portal. Try again.");
    } catch {
      showToast("Couldn't open the billing portal. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const cancelPlan = async () => {
    if (!canManage || !activeProduct || cancelFor !== buyer) return;
    setBusy("cancel");
    try {
      await billingAnswer(cancel({ productId: activeProduct.id }));
    } catch (error) {
      showToast(
        error instanceof UnconfirmedError
          ? "Cancellation unconfirmed. Check your plan."
          : "Couldn't cancel the subscription. Try again.",
      );
    } finally {
      await refetch().catch(() => null);
      setBusy(null);
    }
  };

  /* Signed in + no customer yet = Autumn still loading, not a free plan.
     With billing off it never answers, so nothing waits for it. */
  const loading =
    !isLoaded ||
    billing === "unknown" ||
    (billing === "on" && isLoading && !error && !customer);

  return (
    <>
      <SettingsHeader
        title="Billing"
        description={workspace ? `Plan and usage for ${workspace.name}.` : "Your workspace plan and usage."}
      />
      {loading ? (
        <SettingsCard>
          <div className="p-4">
            <span role="status" className="text-sm text-muted-foreground">{BILLING_LOADING}</span>
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="mt-3 h-4 w-32" />
            <Skeleton className="mt-2 h-3 w-40" />
          </div>
        </SettingsCard>
      ) : !user ? (
        <SettingsCard>
          <SettingsRow
            icon={IconLogin2}
            title="You're signed out"
            description="Sign in to see your plan and manage billing."
            control={
              <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                Sign in
              </Button>
            }
          />
        </SettingsCard>
      ) : billing === "off" ? (
        <NoPlans />
      ) : confirmation ? (
        <BillingReadNotice
          message={confirmation.timedOut
            ? "Your plan change hasn't appeared yet. Check again before starting another checkout."
            : "Checking your plan after checkout…"}
          onRetry={confirmation.timedOut ? confirmation.retry : undefined}
        />
      ) : !customer ? (
        <BillingReadNotice
          message={error?.code === "billing_workspace_unavailable" ? error.message : "We couldn't load your workspace plan."}
          onRetry={buyer ? () => void refetch().catch(() => null) : undefined}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <SettingsCard>
            <div className="p-4">
              <div className="text-sm font-medium">Current plan</div>
              <div className="mt-2 flex items-center gap-2.5">
                {activeProduct ? (
                  <PlanBadge
                    plan={activeProduct.id as PlanId}
                    className="h-4 w-auto"
                  />
                ) : (
                  <span className="text-lg/6 font-semibold tracking-tight">
                    Free
                  </span>
                )}
                {canManage && isPaid && (
                  <span className="rounded-full bg-black/[0.06] px-2 py-0.5 text-[11px]/4 font-semibold text-muted-foreground dark:bg-white/[0.08]">
                    {statusLabel}
                  </span>
                )}
              </div>
              {planSubline && (
                <p className="mt-1.5 text-[13px]/[18px] text-muted-foreground">
                  {planSubline}
                </p>
              )}
            </div>
          </SettingsCard>

          <UsageCard />

          {canManage ? <SettingsCard>
            <SettingsRow
              icon={IconArrowUpRight}
              title={isPaid ? "Change plan" : "Upgrade your plan"}
              description={
                isPaid
                  ? "Compare plans and switch without leaving FES AI."
                  : "Get every model, larger uploads and more usage."
              }
              control={
                <Button onClick={() => setUpgradeFor(buyer)}>
                  {isPaid ? "Compare plans" : "View plans"}
                </Button>
              }
            />
            <SettingsRow
              title="Manage billing"
              description="Open the Stripe portal to update payment methods, view invoices, and download receipts."
              control={
                <Button
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() => void openPortal()}
                >
                  {busy === "portal" ? "Opening…" : "Manage billing"}
                </Button>
              }
            />
            {isPaid && !scheduledCancel && (
              <SettingsRow
                title="Cancel subscription"
                description={
                  periodEnd
                    ? `You'll keep access until ${dateLabel(periodEnd)}.`
                    : "You'll keep access until the end of the current period."
                }
                control={
                  <Button
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => setCancelFor(buyer)}
                  >
                    {busy === "cancel" ? "Canceling…" : "Cancel"}
                  </Button>
                }
              />
            )}
          </SettingsCard> : (
            <SettingsCard>
              <SettingsRow title="Workspace billing" description="Only workspace owners and admins can change the plan or manage payments." />
            </SettingsCard>
          )}
        </div>
      )}
      <ConfirmDialog
        open={canManage && buyer !== null && cancelFor === buyer}
        onOpenChange={(open) => setCancelFor(open ? buyer : null)}
        title="Cancel your subscription?"
        message={
          periodEnd
            ? `You'll keep access until ${dateLabel(periodEnd)}, then drop to the free plan.`
            : "You'll keep access until the end of the current period, then drop to the free plan."
        }
        confirmLabel="Cancel subscription"
        destructive
        onConfirm={() => void cancelPlan()}
      />
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
      <UpgradeDialog open={canManage && buyer !== null && upgradeFor === buyer} onOpenChange={(open) => setUpgradeFor(open ? buyer : null)} />
    </>
  );
}
