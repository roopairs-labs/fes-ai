"use client";

import { useMemo, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconCheck } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { BillingReadNotice } from "@/components/settings/billing-read-notice";
import { rememberPlanCheckout } from "@/components/settings/use-checkout-confirmation";
import { Button } from "@/components/ui/button";
import { useCustomer, usePricingTable } from "@/lib/billing";
import { billingAnswer, chargeCard, UnconfirmedError } from "@/lib/billing-answer";
import { captureCheckoutStarted } from "@/lib/funnel";
import { formatUsd } from "@/lib/money";
import { findActivePlanProduct } from "@/lib/plan";
import { monthlyPlanPrice, type PlanPrices } from "@/lib/plan-price";
import { showToast } from "@/lib/toasts";
import { cn } from "@/lib/utils";
import {
  PLAN_DEFINITIONS,
  type PlanDefinition,
  type PricingPlanId,
} from "./plan-catalog";
import { PlanMark } from "./plan-mark";

type Scenario =
  | "active"
  | "scheduled"
  | "new"
  | "renew"
  | "upgrade"
  | "downgrade"
  | undefined;

type PendingChange = {
  buyer: string;
  plan: PlanDefinition;
  action: "upgrade" | "downgrade" | "renew" | "cancel";
};

function actionLabel(scenario: Scenario, planId: PricingPlanId) {
  if (scenario === "active") return "Current plan";
  if (scenario === "scheduled") return "Scheduled";
  if (scenario === "renew") return "Renew";
  if (scenario === "downgrade")
    return planId === "free" ? "Move to Free" : "Downgrade";
  if (scenario === "upgrade") return "Upgrade";
  return planId === "free" ? "Start free" : "Choose plan";
}

function PlanCard({
  plan,
  price,
  scenario,
  busy,
  waiting,
  readOnly,
  compact,
  onChoose,
}: {
  plan: PlanDefinition;
  price: number | undefined;
  scenario: Scenario;
  busy: boolean;
  /** Nothing is known about this person's plan yet. */
  waiting: boolean;
  readOnly: boolean;
  compact: boolean;
  onChoose: () => void;
}) {
  const taken = busy || scenario === "active" || scenario === "scheduled";
  const featured = plan.id === "turbo";

  return (
    <article
      className={cn(
        "relative flex min-w-0 flex-col rounded-2xl bg-surface p-5 ring-1 ring-border",
        featured && "ring-2 ring-foreground/25",
        compact && "p-4",
      )}
    >
      {featured && !compact && (
        <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-1 text-[11px] font-semibold text-primary-foreground">
          Most picked
        </span>
      )}
      <div className="flex h-11 items-center">
        <PlanMark plan={plan.id} large />
      </div>
      <h2 className="mt-3 text-base font-semibold tracking-tight">
        {plan.tagline}
      </h2>
      <p className="mt-1 text-[13px]/5 text-muted-foreground">
        {plan.description}
      </p>
      {price === undefined ? (
        <p className="mt-4 text-[13px] text-muted-foreground">
          {waiting ? "Checking price…" : "Price unavailable"}
        </p>
      ) : (
        <div className="mt-4 flex items-baseline gap-1">
          <span className="text-3xl font-semibold tracking-tight">{formatUsd(price)}</span>
          <span className="text-[12px] text-muted-foreground">
            {plan.id === "free" ? "forever" : "USD / month"}
          </span>
        </div>
      )}
      {!compact && (
        <ul className="mt-5 flex flex-1 flex-col gap-2.5">
          {plan.features.map(({ label }) => (
            <li
              key={label}
              className="flex gap-2 text-[13px]/5 text-foreground/85"
            >
              <IconCheck
                size={15}
                stroke={2.2}
                className="mt-0.5 shrink-0 text-muted-foreground"
              />
              {label}
            </li>
          ))}
        </ul>
      )}
      {(!readOnly || scenario === "active") && <Button
        size="lg"
        variant={featured && !taken ? "default" : "secondary"}
        className="mt-5 w-full"
        disabled={taken || waiting}
        onClick={onChoose}
      >
        {busy ? "Working on it…" : actionLabel(scenario, plan.id)}
      </Button>}
    </article>
  );
}

export function PlanPicker({
  compact = false,
  includeFree = true,
  onComplete,
  publicPrices,
}: {
  compact?: boolean;
  includeFree?: boolean;
  onComplete?: () => void;
  publicPrices?: PlanPrices;
}) {
  const { user, isLoaded: userLoaded } = useUser();
  const {
    products,
    isLoading,
    error,
    refetch: refetchPrices,
  } = usePricingTable();
  const {
    buyer,
    workspace,
    customer,
    checkout,
    attach,
    refetch,
    isLoading: customerLoading,
    error: customerError,
  } = useCustomer();
  const [busyPlan, setBusyPlan] = useState<PricingPlanId | null>(null);
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(
    null,
  );
  const [authOpen, setAuthOpen] = useState(false);
  const readOnly = Boolean(workspace && !workspace.canManage);

  const productById = useMemo(
    () => new Map((products ?? []).map((product) => [product.id, product])),
    [products],
  );
  const activePlan =
    customer && (findActivePlanProduct(customer)?.id ?? "free");
  const billingError = error ?? customerError;
  const waiting = !userLoaded || Boolean(user && !billingError && (isLoading || customerLoading));
  const retry = () => {
    void Promise.allSettled([refetchPrices(), refetch()]);
  };
  const plans = includeFree
    ? PLAN_DEFINITIONS
    : PLAN_DEFINITIONS.filter((plan) => plan.id !== "free");

  const choosePlan = async (plan: PlanDefinition) => {
    if (!userLoaded) return;
    if (!user) {
      setAuthOpen(true);
      return;
    }
    if (!buyer || !workspace?.canManage) return;
    if (billingError) {
      retry();
      return;
    }

    const product = productById.get(plan.id);
    if (!product || (plan.id !== "free" && monthlyPlanPrice(product) === undefined)) {
      showToast("That plan isn't available right now. Try again shortly.");
      return;
    }

    setBusyPlan(plan.id);
    try {
      const { url } = await billingAnswer(checkout({ productId: plan.id }));
      if (url) {
        // Capture before the page is handed to Stripe — after `assign` there's
        // no telling how much of this document still exists.
        captureCheckoutStarted(plan.id, "stripe");
        rememberPlanCheckout(buyer, plan.id);
        window.location.assign(url);
        return;
      }

      const scenario = product.scenario as Scenario;
      setPendingChange({
        buyer,
        plan,
        action:
          scenario === "downgrade"
            ? plan.id === "free"
              ? "cancel"
              : "downgrade"
            : scenario === "renew"
              ? "renew"
              : "upgrade",
      });
    } catch {
      showToast("Couldn't start checkout. Try again.");
    } finally {
      setBusyPlan(null);
    }
  };

  const confirmChange = async () => {
    if (!pendingChange || pendingChange.buyer !== buyer || !workspace?.canManage) return;
    const change = pendingChange;
    setBusyPlan(change.plan.id);
    if (change.action !== "cancel") {
      captureCheckoutStarted(change.plan.id, "in_app");
    }
    try {
      const charge = await chargeCard(attach({ productId: change.plan.id }));
      if (charge === "paying") return;
      showToast(
        change.plan.id === "free"
          ? "Your move to Free is scheduled."
          : `You're moving to ${change.plan.name}.`,
      );
      setPendingChange(null);
      onComplete?.();
    } catch (error) {
      showToast(
        error instanceof UnconfirmedError
          ? "Change unconfirmed. Check your plan."
          : "Couldn't change your plan. Try again.",
      );
      retry();
    } finally {
      setBusyPlan(null);
    }
  };

  return (
    <>
      {user && (waiting || billingError) && (
        <div className="mb-4">
          {billingError ? (
            <BillingReadNotice
              message={billingError.code === "billing_workspace_unavailable" ? billingError.message : "Pricing is temporarily unavailable."}
              onRetry={buyer ? retry : undefined}
            />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">Loading your plan options…</p>
          )}
        </div>
      )}
      {readOnly && (
        <p className="mb-4 text-sm text-muted-foreground">Only workspace owners and admins can change the plan.</p>
      )}
      <div
        className={cn(
          "grid gap-3",
          compact ? "sm:grid-cols-3" : "md:grid-cols-2 xl:grid-cols-4",
        )}
      >
        {plans.map((plan) => {
          const product = productById.get(plan.id);
          const listedScenario = product?.scenario as Scenario;
          const price = plan.id === "free" ? 0 : user
            ? monthlyPlanPrice(product)
            : publicPrices?.[plan.id];
          const scenario = waiting || billingError
            ? undefined
            : activePlan === plan.id
              ? "active"
              : listedScenario === "active"
                ? undefined
                : listedScenario;
          return (
            <PlanCard
              key={plan.id}
              plan={plan}
              price={price}
              scenario={scenario}
              busy={busyPlan === plan.id}
              waiting={waiting}
              readOnly={readOnly}
              compact={compact}
              onChoose={() => void choosePlan(plan)}
            />
          );
        })}
      </div>

      <ConfirmDialog
        open={pendingChange !== null && pendingChange.buyer === buyer && workspace?.canManage === true}
        onOpenChange={(open) => {
          if (!open && busyPlan === null) setPendingChange(null);
        }}
        title={
          pendingChange?.action === "cancel"
            ? "Move to the Free plan?"
            : `Switch to ${pendingChange?.plan.name ?? "this plan"}?`
        }
        message={
          pendingChange?.action === "cancel"
            ? "Your paid access continues until the end of this billing period."
            : "The price is prorated automatically. Your new allowance will appear as soon as it is ready."
        }
        confirmLabel={
          pendingChange?.action === "cancel" ? "Move to Free" : "Confirm switch"
        }
        destructive={pendingChange?.action === "cancel"}
        onConfirm={() => void confirmChange()}
      />
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </>
  );
}
