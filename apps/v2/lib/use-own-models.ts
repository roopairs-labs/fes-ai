"use client";

import { useEffect, useMemo, useState } from "react";

import { api } from "@whirl/backend/convex/_generated/api";
import { NO_KEY_STATE, type OwnModels } from "@/lib/own-models";
import { useMemberQuery } from "@/lib/use-member-query";

/* The models on the person's own plans and keys. Cache-then-replace like the
   catalog (lib/model-catalog.ts), so a picked one paints at once on the next
   visit. It goes when the person does (lib/last-person.ts). */

const CACHE_KEY = "own-models";
const NONE: OwnModels = { plans: [], keyed: [], state: NO_KEY_STATE };

function readCache(): OwnModels {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null") as Partial<OwnModels> | null;
    const { plans, keyed, state = NO_KEY_STATE } = saved ?? {};
    return Array.isArray(plans) &&
      plans.every((plan) => Array.isArray(plan?.models)) &&
      Array.isArray(keyed) &&
      Array.isArray(state?.held)
      ? { plans, keyed, state }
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
  const state = useMemberQuery(api.modelKeys.menu.state, {}, "your keys");

  useEffect(() => {
    if (!plans || !keyed || !state) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ plans, keyed, state }));
    } catch {
      // private mode etc. — next visit just loads the slow way
    }
  }, [plans, keyed, state]);

  return useMemo(
    () => ({
      plans: plans ?? cached.plans,
      keyed: keyed ?? cached.keyed,
      state: state ?? cached.state,
      loaded: plans !== undefined && keyed !== undefined && state !== undefined,
    }),
    [plans, keyed, state, cached],
  );
}
