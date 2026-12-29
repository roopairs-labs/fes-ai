"use client";

import { useEffect, useRef, useState } from "react";
import { IconPlus } from "@tabler/icons-react";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { Button } from "@/components/ui/button";
import {
  MAX_TOPUP_USD,
  MIN_TOPUP_USD,
  TOPUP_PRESETS,
} from "@/lib/extra-usage";
import { formatUsd } from "@/lib/money";
import { SettingsCard } from "../settings-rows";
import { rememberCreditsCheckout } from "./credits-checkout-return";

const WELL_SHADOW =
  "shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]";

export function TopUpCard({ buyer, granted, workspaceId }: {
  buyer: string;
  granted: number;
  workspaceId: Id<"workspaces">;
}) {
  const checkout = useAction(api.billing.creditsCheckout.start);
  const [preset, setPreset] = useState<number | null>(TOPUP_PRESETS[1]);
  const [customText, setCustomText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef(false);
  const amount = preset ?? Number(customText);
  const valid = Number.isSafeInteger(amount) && amount >= MIN_TOPUP_USD && amount <= MAX_TOPUP_USD;

  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      inFlight.current = false;
      setBusy(false);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  const handleBuy = async () => {
    if (inFlight.current || !valid) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const { url } = await checkout({ amount, expectedWorkspaceId: workspaceId });
      rememberCreditsCheckout(buyer, granted, amount);
      window.location.assign(url);
    } catch (error) {
      const data: unknown = error instanceof ConvexError ? error.data : null;
      const message = data && typeof data === "object" && "message" in data && typeof data.message === "string"
        ? data.message
        : "We couldn’t open secure checkout. Try again.";
      setProblem(message);
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <SettingsCard>
      <div className="p-4">
        <span className="text-sm font-medium">Buy credits</span>
        <p className="mt-0.5 text-[13px]/[18px] text-muted-foreground">
          Pay by card in Stripe Checkout. Credits kick in when your plan&apos;s included usage runs out and never expire.
        </p>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {TOPUP_PRESETS.map((value) => {
            const active = preset === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                disabled={busy}
                onClick={() => setPreset(value)}
                className={`h-9 min-w-14 cursor-pointer rounded-full px-3 text-[13.5px]/4 font-medium tabular-nums transition-[background-color,color] duration-150 ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : `bg-well text-muted-foreground ${WELL_SHADOW} hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_5%)] hover:text-foreground`
                }`}
              >
                ${value}
              </button>
            );
          })}

          <label
            className={`flex h-9 items-center rounded-full bg-well px-3 transition-shadow duration-150 ${
              preset === null
                ? "shadow-[inset_0_0_0_1.5px_var(--foreground)]"
                : WELL_SHADOW
            }`}
          >
            <span className="text-[13px] text-muted-foreground">$</span>
            <input
              type="number"
              inputMode="numeric"
              aria-label="Custom amount in dollars"
              min={MIN_TOPUP_USD}
              max={MAX_TOPUP_USD}
              step={1}
              placeholder="Custom"
              value={customText}
              disabled={busy}
              onFocus={() => setPreset(null)}
              onChange={(event) => {
                setCustomText(event.target.value);
                setPreset(null);
              }}
              className="h-full w-18 bg-transparent px-1 text-[13px] font-medium tabular-nums outline-none placeholder:font-normal placeholder:text-muted-foreground"
            />
          </label>
        </div>

        {preset === null && customText !== "" && !valid && (
          <p className="mt-2 text-[12px] text-destructive">
            Enter a whole-dollar amount from ${MIN_TOPUP_USD} to ${MAX_TOPUP_USD}.
          </p>
        )}
        {problem && <p role="alert" className="mt-2 text-sm text-destructive">{problem}</p>}

        <Button
          size="lg"
          className="mt-4 w-full"
          disabled={busy || !valid}
          onClick={() => void handleBuy()}
        >
          <IconPlus size={15} />
          {busy ? "Opening checkout…" : valid ? `Continue to checkout · ${formatUsd(amount)}` : "Continue to checkout"}
        </Button>
      </div>

    </SettingsCard>
  );
}
