import type { Metadata } from "next";

import { PricingPage } from "@/components/pricing/pricing-page";
import { readPublicOffer } from "@/lib/public-offer";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Pricing · FES AI",
  description: "What FES AI costs, and what you get for free.",
  path: "/pricing",
});

/* Rebuilt at most every five minutes, like /about/pricing. */
export const revalidate = 300;

export default async function Page() {
  return <PricingPage offer={await readPublicOffer()} />;
}
