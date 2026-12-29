"use client";

import { useCallback, useMemo } from "react";

import { useDeploymentFeatures } from "@/lib/deployment-features";
import { useModelAccess } from "@/lib/model-access";
import { useComposerModels } from "@/lib/model-catalog";
import { payerOf, PLATINUM_INCLUDED_MODEL } from "@/lib/model-payer";
import type { ComposerModel } from "@/lib/models";
import { composerLineup } from "@/lib/own-models";
import { useFreeTier } from "@/lib/use-free-tier";
import { useOwnModels } from "@/lib/use-own-models";

/* What the composer and its model menu both work from, so they agree: the
   lineup, what the plan with us locks, and the free tier. A locked chat runs on
   FES AI's own route, so a person's plans and keys add nothing there. */

export function useComposerLineup(pick: string, isLocked: boolean) {
  const catalog = useComposerModels();
  const own = useOwnModels();
  const access = useModelAccess();
  const freeTier = useFreeTier(access.isPaid);

  const allModels = useMemo(
    () => (isLocked ? catalog : composerLineup(catalog, own, { pick, loaded: own.loaded })),
    [isLocked, catalog, own, pick],
  );
  const { locked: lockedByPlan, isPaid, isPlatinum } = access;
  const { billing } = useDeploymentFeatures();
  const freeModel = freeTier?.modelKey ?? null;
  const payer = useCallback(
    (model: ComposerModel) =>
      payerOf(model, {
        state: own.state,
        billing,
        isPaid,
        includedModel: isPlatinum ? PLATINUM_INCLUDED_MODEL : null,
        freeModel,
      }),
    [own.state, billing, isPaid, isPlatinum, freeModel],
  );
  const planProviders = useMemo(() => own.plans.map(({ provider }) => provider), [own.plans]);
  const locked = useCallback(
    (key: string) => (isLocked || !own.keyed.includes(key)) && lockedByPlan(key),
    [isLocked, own.keyed, lockedByPlan],
  );

  return { allModels, own, isPaid, locked, locks: access.locks, freeTier, payer, planProviders };
}
