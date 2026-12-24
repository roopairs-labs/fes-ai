"use client";

import { useEffect, useState } from "react";
import { useConvexConnectionState } from "convex/react";

/* The composer's "Offline" hint. Convex holds mutations while the socket
   is down and sends them when it is back, so nothing is disabled: the hint
   just says why a send looks slow. It waits OFFLINE_HINT_DELAY_MS before
   showing, so a blip never flashes it, and never shows before the first
   connection (that is loading, not offline). */

export const OFFLINE_HINT_DELAY_MS = 2_000;

type Connection = {
  isWebSocketConnected: boolean;
  hasEverConnected: boolean;
  /** Times the client has connected; constant through one outage, so it
   *  names the outage. */
  connectionCount: number;
};

/** Down after having been up: an outage, named by its connectionCount. */
export function outageOf(state: Connection): number | null {
  return state.hasEverConnected && !state.isWebSocketConnected
    ? state.connectionCount
    : null;
}

/**
 * Whether the hint shows: in an outage that has lasted the delay (the
 * caller's timer recorded `lateOutage` for it). Reconnecting hides it at
 * once; a new outage starts its own delay.
 */
export function offlineHintVisible(
  state: Connection,
  lateOutage: number | null,
): boolean {
  const outage = outageOf(state);
  return outage !== null && lateOutage === outage;
}

export function useOfflineHint(): boolean {
  const state = useConvexConnectionState();
  const outage = outageOf(state);
  const [lateOutage, setLateOutage] = useState<number | null>(null);
  useEffect(() => {
    if (outage === null) return;
    const timer = setTimeout(() => setLateOutage(outage), OFFLINE_HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [outage]);
  return offlineHintVisible(state, lateOutage);
}
