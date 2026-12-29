"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConvexAuth } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { useCustomer } from "@/lib/billing";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { useComposerModels } from "@/lib/model-catalog";
import { isCustomModelKey } from "@/lib/models";
import { isPlatinumPlan } from "@/lib/plan";
import { useCachedPlan } from "@/lib/plan-cache";
import { isModelLocked, planLocks, type PlanLocks } from "@/lib/plan-locks";
import { useMemberQuery } from "@/lib/use-member-query";

/* Who may use which model, for the composer's picker. The restriction list
   comes from the console's Models tab (which preset tiers are paid-only);
   the plan comes from Autumn via the same cached-plan trick the user row
   uses. Both are cache-then-replace, so locks paint instantly and
   correctly on repeat visits. */

const CACHE_KEY = "tier-access";

/* Mirrors DEFAULT_RESTRICTED_TIERS in convex/models.ts — the answer before
   the first visit's live read lands. */
const DEFAULT_RESTRICTED = ["Auto", "Basic", "Max", "Image"];

function readAccessCache(): string[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return DEFAULT_RESTRICTED;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_RESTRICTED;
    return parsed.filter((tier): tier is string => typeof tier === "string");
  } catch {
    return DEFAULT_RESTRICTED;
  }
}

export type ModelAccess = {
  /** null while the plan is genuinely unknown (first visit, Autumn still
   *  answering) — show no locks rather than flashing them at a paid user. */
  isPaid: boolean | null;
  /** On Platinum, which includes one model. */
  isPlatinum: boolean;
  /** Whether this model key is off-limits on the current plan. */
  locked: (key: string) => boolean;
  /** The capabilities the current plan leaves out (lib/plan-locks.ts). */
  locks: PlanLocks;
};

export function useModelAccess(): ModelAccess {
  const { isAuthenticated } = useConvexAuth();
  const imageUntil = useMemberQuery(api.slots.imageAccess, {}, "image pass");
  const [expiredImageUntil, setExpiredImageUntil] = useState<number | null>(
    null,
  );
  const imagePass = imageUntil != null && imageUntil !== expiredImageUntil;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const remaining = (imageUntil ?? 0) - Date.now();
      if (remaining > 0)
        timer = setTimeout(update, Math.min(remaining, 2_147_483_647));
      else setExpiredImageUntil(imageUntil ?? null);
    };
    const frame = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [imageUntil]);
  const { buyer, customer, isLoading: customerLoading, error } = useCustomer();
  /* An errored fetch (the pre-auth window on reload) is "unsettled", not
     "free" — a false Free reading here downgrades the picker's stored
     model out from under the user. */
  const plan = useCachedPlan(
    buyer,
    customer,
    customerLoading || error != null,
  );

  const [cachedRestricted, setCachedRestricted] =
    useState<string[]>(DEFAULT_RESTRICTED);

  /* Read a frame after mount so SSR and hydration never touch storage —
     mirrors lib/name-cache.ts. */
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      setCachedRestricted(readAccessCache());
    });
    return () => cancelAnimationFrame(id);
  }, []);

  const live = useMemberQuery(api.models.tierAccess, {}, "model access");

  useEffect(() => {
    if (!live) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(live.restrictedTiers));
    } catch {
      // private mode etc. — next visit just loads the slow way
    }
  }, [live]);

  const restricted = useMemo(
    () => new Set(live ? live.restrictedTiers : cachedRestricted),
    [live, cachedRestricted],
  );

  /* A deployment without billing has no plans to sell — everyone gets
     everything, the same way the server treats them. */
  const { billing, planGates } = useDeploymentFeatures();
  const isPaid = !billing ? true : plan ? plan.planId !== null : null;
  const locks = planLocks(planGates, isPaid);
  const models = useComposerModels();

  /* Where models are for paid plans, free users get exactly the unrestricted
     tiers and admin catalog models are a paid perk wholesale. Paid (and
     unknown) plans see no locks — the server re-checks everything anyway. */
  const locked = useCallback(
    (key: string): boolean =>
      // Wait for the pass query before downgrading a persisted Image selection.
      !(
        key === "Image" &&
        (imagePass || (isAuthenticated && imageUntil === undefined))
      ) &&
      isModelLocked(key, {
        locks,
        restricted,
        paints:
          key === "Image" ||
          (isCustomModelKey(key) &&
            models.some((model) => model.key === key && model.imageOutput)),
      }),
    [locks, models, restricted, imagePass, isAuthenticated, imageUntil],
  );

  return { isPaid, isPlatinum: billing && isPlatinumPlan(plan?.planId), locked, locks };
}
