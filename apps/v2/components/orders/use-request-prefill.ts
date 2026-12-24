"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

import { readPrefillFrom, type RequestPrefill } from "./order-model";

/* /orders#url=&qty=&title= (the chat handing off a product) or the older
   ?url=... query opens the request form filled in. It never submits: the
   person reviews and sends it. Both are stripped once read so refresh and
   back stay clean. The face stays mounted between visits, so this runs on
   every arrival at /orders, and on a hash change while already there. */

export type Prefill = RequestPrefill & { rejectedUrl: boolean };

export function useRequestPrefill(
  onPrefill: (prefill: Prefill) => void,
  onOrder: (id: string) => void,
): boolean {
  const ordersOpen = usePathname() === "/orders";
  const latest = useRef({ onPrefill, onOrder });

  useEffect(() => {
    latest.current = { onPrefill, onOrder };
  });

  useEffect(() => {
    if (!ordersOpen) return;
    const take = () => {
      const order = new URLSearchParams(window.location.hash.slice(1)).get("order");
      if (order) {
        window.history.replaceState(null, "", "/orders");
        latest.current.onOrder(order.length <= 128 ? order : "invalid");
        return;
      }
      const prefill = readPrefillFrom(window.location);
      if (!prefill) return;
      window.history.replaceState(null, "", "/orders");
      latest.current.onPrefill(prefill);
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, [ordersOpen]);

  return ordersOpen;
}
