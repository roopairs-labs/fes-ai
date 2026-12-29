"use client";

import { useEffect, useState } from "react";

import { findActivePlanProduct, PAID_PLAN_IDS, type CustomerLike } from "@/lib/plan";

const MAX_CHECKS = 5;
const CHECK_INTERVAL_MS = 2_000;
const CHECKOUT_KEY = "billing:plan-checkout";
const MAX_CHECKOUT_AGE = 25 * 60 * 1_000;

export function rememberPlanCheckout(buyer: string, productId: string) {
  try {
    sessionStorage.setItem(CHECKOUT_KEY, JSON.stringify({ buyer, productId, at: Date.now() }));
  } catch {
    return;
  }
}

function matchingCheckout(buyer: string, productId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) ?? "null");
    return saved?.buyer === buyer && saved.productId === productId && Date.now() - saved.at < MAX_CHECKOUT_AGE;
  } catch {
    return false;
  }
}

export function useCheckoutConfirmation(
  buyer: string | null,
  customer: CustomerLike,
  refetch: () => Promise<CustomerLike>,
) {
  const [pending, setPending] = useState<{ buyer: string; productId: string } | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const productId = pending?.buyer === buyer ? pending.productId : null;
  const confirmed = productId !== null && findActivePlanProduct(customer)?.id === productId;

  useEffect(() => {
    if (!buyer) return;
    const product = new URLSearchParams(window.location.search).get("checkout");
    if (product && PAID_PLAN_IDS.some((id) => id === product) && matchingCheckout(buyer, product)) {
      setPending({ buyer, productId: product });
      setTimedOut(false);
    }
  }, [buyer]);

  useEffect(() => {
    if (!buyer || !productId) return;
    if (confirmed) {
      const url = new URL(window.location.href);
      if (url.searchParams.get("checkout") === productId) {
        url.searchParams.delete("checkout");
        window.history.replaceState(null, "", url);
      }
      setPending(null);
      setTimedOut(false);
      return;
    }
    if (timedOut) return;

    let remaining = MAX_CHECKS;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      await refetch().catch(() => null);
      if (stopped) return;
      if (--remaining === 0) setTimedOut(true);
      else timer = setTimeout(check, CHECK_INTERVAL_MS);
    };
    timer = setTimeout(check, CHECK_INTERVAL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [confirmed, buyer, productId, refetch, timedOut]);

  if (!buyer || !productId || confirmed) return null;
  return {
    timedOut,
    retry: () => setTimedOut(false),
  };
}
