import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { metadata as notFoundMetadata } from "@/app/not-found";
import { PayingForAi } from "@/components/marketing/paying-for-ai";
import {
  PAYING_FOR_AI_DESCRIPTION,
  PAYING_FOR_AI_PATH,
  PAYING_FOR_AI_TITLE,
} from "@/lib/paying-for-ai";
import { readPublicOffer } from "@/lib/public-offer";
import { publicPageMetadata } from "@/lib/seo";

/* Asked on every visit: a build or a cached copy from before the switch
   would show this page, or a 404, after it stopped being true. */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { aiPlans } = await readPublicOffer();
  /* Named like any other missing page, not by the layout it would be in. */
  if (!aiPlans?.length) return { title: { absolute: String(notFoundMetadata.title) } };
  return publicPageMetadata({
    title: `${PAYING_FOR_AI_TITLE} · FES AI`,
    description: PAYING_FOR_AI_DESCRIPTION,
    path: PAYING_FOR_AI_PATH,
  });
}

export default async function PayingForAiPage() {
  const { aiPlans, keyProviders = [], paidPlans } = await readPublicOffer();
  if (!aiPlans?.length) notFound();
  return <PayingForAi providers={aiPlans} keyProviders={keyProviders} paidPlans={paidPlans} />;
}
