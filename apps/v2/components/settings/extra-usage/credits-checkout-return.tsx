"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { readExtraUsage } from "@/lib/extra-usage";
import type { CustomerLike } from "@/lib/plan";
import { SettingsCard } from "../settings-rows";

const MAX_RETURN_AGE_MS = 25 * 60 * 1_000;
const CHECK_DELAYS_MS = [0, 800, 1_700, 3_200];
const CHECKOUT_KEY = "credits:checkout";

export function rememberCreditsCheckout(buyer: string, granted: number, amount: number) {
  try {
    sessionStorage.setItem(CHECKOUT_KEY, JSON.stringify({ buyer, expected: granted + amount, at: Date.now() }));
  } catch {
    return;
  }
}

function expectedCredits(buyer: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) ?? "null");
    if (saved?.buyer === buyer && Number.isFinite(saved.expected) && Date.now() - saved.at < MAX_RETURN_AGE_MS) {
      return saved.expected as number;
    }
  } catch {
    return null;
  }
  return null;
}

function clearCheckout() {
  try {
    sessionStorage.removeItem(CHECKOUT_KEY);
  } catch {
    return;
  }
}

export function CreditsCheckoutReturn({
  buyer,
  refetch,
  onConfirmed,
  onDismiss,
}: {
  buyer: string;
  refetch: () => Promise<CustomerLike | undefined>;
  onConfirmed: () => void;
  onDismiss: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"checking" | "ready" | "pending" | "failed" | "unmatched">("checking");
  const refresh = useRef(refetch);
  useEffect(() => { refresh.current = refetch; }, [refetch]);

  useEffect(() => {
    const expected = expectedCredits(buyer);
    if (expected === null) {
      setState("unmatched");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checked = false;

    const check = (index: number) => {
      timer = setTimeout(async () => {
        const customer = await refresh.current().catch(() => null);
        if (cancelled) return;
        if (customer) {
          checked = true;
          if (readExtraUsage(customer).included + 1e-8 >= expected) {
            clearCheckout();
            const url = new URL(window.location.href);
            url.searchParams.delete("checkout");
            window.history.replaceState(null, "", url);
            setState("ready");
            onConfirmed();
            return;
          }
        }
        if (index < CHECK_DELAYS_MS.length - 1) check(index + 1);
        else setState(checked ? "pending" : "failed");
      }, CHECK_DELAYS_MS[index]);
    };
    check(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt, buyer, onConfirmed]);

  const message = {
    checking: "Checking your credit balance after checkout…",
    ready: "Your credit balance is up to date.",
    pending: "We haven’t confirmed new credits yet. If you paid, wait for your balance to update before buying again.",
    failed: "We couldn’t check your credit balance. Check it again before making another payment.",
    unmatched: "This checkout can’t be matched to this workspace. If you paid, check the workspace that started it before trying again.",
  }[state];
  return (
    <SettingsCard className="flex flex-wrap items-center justify-between gap-2 p-4">
      <p role="status" className="text-sm text-muted-foreground">{message}</p>
      {(state === "pending" || state === "failed") && (
        <Button variant="secondary" onClick={() => {
          setState("checking");
          setAttempt((current) => current + 1);
        }}>Check balance</Button>
      )}
      {state === "unmatched" && <Button variant="secondary" onClick={onDismiss}>Dismiss</Button>}
    </SettingsCard>
  );
}
