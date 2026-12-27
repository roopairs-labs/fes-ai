"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

/* Code that loads the first time something needs it and is simply there
   from then on.

   next/dynamic does this too, but it suspends on its first render even when
   the code has already arrived, and React keeps a fallback up for 300 ms
   once it has shown one: a blink in the middle of opening a chat. Here the
   component gets null until the code is in, so it can keep showing what it
   already shows while it waits, and code that was warmed earlier renders on
   the first frame. */

export type OnDemand<T> = {
  /** Starts the load, or joins the one under way. A failed load is
   *  forgotten, so the next call tries again. */
  load: () => Promise<T>;
  /** Starts the load early, for code that is likely to be wanted. A failure
   *  here is left for whoever really needs the code to report. */
  warm: () => void;
  current: () => T | null;
  subscribe: (onLoaded: () => void) => () => void;
};

export function onDemand<T extends object>(
  importer: () => Promise<T>,
): OnDemand<T> {
  let loaded: T | null = null;
  let loading: Promise<T> | null = null;
  const waiting = new Set<() => void>();

  const load = () => {
    loading ??= importer().then(
      (value) => {
        loaded = value;
        for (const onLoaded of [...waiting]) onLoaded();
        return value;
      },
      (error: unknown) => {
        loading = null;
        throw error;
      },
    );
    return loading;
  };

  return {
    load,
    warm: () => void load().catch(() => {}),
    current: () => loaded,
    subscribe: (onLoaded) => {
      waiting.add(onLoaded);
      return () => waiting.delete(onLoaded);
    },
  };
}

/** The code once it is in, null until then. A load that fails is thrown
 *  into the render, for the nearest error boundary to explain. */
export function useOnDemand<T extends object>(code: OnDemand<T>): T | null {
  const loaded = useSyncExternalStore(code.subscribe, code.current, () => null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    let mounted = true;
    code.load().catch((error: unknown) => {
      if (mounted) setFailure({ error });
    });
    return () => {
      mounted = false;
    };
  }, [code]);

  if (failure && !loaded) throw failure.error;
  return loaded;
}
