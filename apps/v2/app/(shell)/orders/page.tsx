import type { Metadata } from "next";

/* The Orders face is rendered by the shell layout (always mounted, so the
   page slide can animate); this route just claims /orders and sets the tab
   title. Deep links carry ?url=, ?qty= and ?title= to prefill a purchase
   request; the client face reads and strips them. Team purchasing is
   private, so it stays out of search results. */

export const metadata: Metadata = {
  title: { absolute: "Orders · FES AI" },
  robots: { index: false, follow: false },
};

export default function OrdersPage() {
  return null;
}
