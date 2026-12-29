"use client";

import { useEffect, useState } from "react";

import { findActivePlanProduct, PAID_PLAN_IDS, type CustomerLike } from "@/lib/plan";

const MAX_CHECKS = 5;
const CHECK_INTERVAL_MS = 2_000;

export function useCheckoutConfirmation(
  enabled: boolean,
  customer: CustomerLike,
  refetch: () => Promise<CustomerLike>,
) {
  const [productId, setProductId] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const confirmed = productId !== null && findActivePlanProduct(customer)?.id === productId;

  useEffect(() => {
    if (!enabled) return;
    const product = new URLSearchParams(window.location.search).get("checkout");
    if (product && PAID_PLAN_IDS.some((id) => id === product)) {
      setProductId(product);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !productId) return;
    if (confirmed) {
      const url = new URL(window.location.href);
      if (url.searchParams.get("checkout") === productId) {
        url.searchParams.delete("checkout");
        window.history.replaceState(null, "", url);
      }
      setProductId(null);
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
  }, [confirmed, enabled, productId, refetch, timedOut]);

  if (!enabled || !productId || confirmed) return null;
  return {
    timedOut,
    retry: () => setTimedOut(false),
  };
}
