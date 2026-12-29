"use client";

import { useEffect, useMemo, useState } from "react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { OwnModels } from "@/lib/own-models";
import { useMemberQuery } from "@/lib/use-member-query";

/* The models on the person's own plans and keys. Cache-then-replace like the
   catalog (lib/model-catalog.ts), so a picked one paints at once on the next
   visit. It goes when the person does (lib/last-person.ts). */

const CACHE_KEY = "own-models";
const NONE: OwnModels = { plans: [], keyed: [] };

function readCache(): OwnModels {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null") as Partial<OwnModels> | null;
    const { plans, keyed } = saved ?? {};
    return Array.isArray(plans) && plans.every((plan) => Array.isArray(plan?.models)) && Array.isArray(keyed)
      ? { plans, keyed }
      : NONE;
  } catch {
    return NONE;
  }
}

/** `loaded` once the server has answered. Until then this is the last answer,
 *  good for painting and nothing else. */
export function useOwnModels(): OwnModels & { loaded: boolean } {
  const [cached, setCached] = useState(NONE);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setCached(readCache()));
    return () => cancelAnimationFrame(frame);
  }, []);

  const plans = useMemberQuery(api.aiPlans.menu.list, {}, "plan models");
  const keyed = useMemberQuery(api.modelKeys.menu.list, {}, "models on your key");

  useEffect(() => {
    if (!plans || !keyed) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ plans, keyed }));
    } catch {
      // private mode etc. — next visit just loads the slow way
    }
  }, [plans, keyed]);

  return useMemo(
    () => ({
      plans: plans ?? cached.plans,
      keyed: keyed ?? cached.keyed,
      loaded: plans !== undefined && keyed !== undefined,
    }),
    [plans, keyed, cached],
  );
}
