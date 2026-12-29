"use client";

import { useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { planNotice } from "@whirl/backend/convex/aiPlans/notice";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";

type Attempt = { isGivenUp: boolean; over: Promise<unknown> };

/* Starting a sign-in takes as long as the provider does, and a request that is
   on its way can't be called back. So one that's given up is cancelled as soon
   as it has started, and until then its code isn't shown. */
export function usePlanStarts() {
  const connect = useAction(api.aiPlans.signIn.connect);
  const cancel = useMutation(api.aiPlans.signIn.cancel);
  const attempts = useRef(new Map<AiPlanProvider, Attempt>());
  const [givenUp, setGivenUp] = useState<AiPlanProvider[]>([]);

  const run = async (provider: AiPlanProvider, attempt: Attempt, last: Attempt | undefined) => {
    /* Only one that was given up can still be going. Cancelling it later would
       take this one's code away. */
    await last?.over;
    if (attempt.isGivenUp) return;
    let id: Awaited<ReturnType<typeof connect>>;
    try {
      id = await connect({ provider, wording: planNotice(provider).version });
    } catch (cause) {
      if (attempt.isGivenUp) return;
      throw cause;
    }
    /* Only this one: another tab may have started its own since. */
    if (!attempt.isGivenUp || !id) return;
    await cancel({ provider, id }).catch((cause: unknown) =>
      showToast(errorText(cause, "Couldn't cancel the sign-in. Try again?")),
    );
  };

  return {
    /** Providers whose sign-in was given up while it was still starting. */
    givenUp,
    /** For someone who has just agreed to the notice. */
    start: (provider: AiPlanProvider): Promise<void> => {
      const attempt: Attempt = { isGivenUp: false, over: Promise.resolve() };
      const started = run(provider, attempt, attempts.current.get(provider));
      attempt.over = started
        .catch(() => {})
        .then(() => {
          const latest = attempts.current.get(provider);
          if (latest === attempt) attempts.current.delete(provider);
          if (latest === attempt || !latest?.isGivenUp)
            setGivenUp((all) => all.filter((one) => one !== provider));
        });
      attempts.current.set(provider, attempt);
      return started;
    },
    /** Does nothing unless a sign-in is still starting. */
    giveUp: (provider: AiPlanProvider) => {
      const attempt = attempts.current.get(provider);
      if (!attempt || attempt.isGivenUp) return;
      attempt.isGivenUp = true;
      setGivenUp((all) => (all.includes(provider) ? all : [...all, provider]));
    },
  };
}
