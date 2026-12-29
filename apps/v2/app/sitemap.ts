import type { MetadataRoute } from "next";

import { PAYING_FOR_AI_PATH } from "@/lib/paying-for-ai";
import { readPublicOffer } from "@/lib/public-offer";
import { SITE_URL } from "@/lib/seo";

const pages = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/pricing", changeFrequency: "monthly", priority: 0.9 },
  { path: "/about", changeFrequency: "monthly", priority: 0.9 },
  { path: "/about/features", changeFrequency: "monthly", priority: 0.8 },
  { path: "/about/developers", changeFrequency: "monthly", priority: 0.7 },
  { path: "/about/pricing", changeFrequency: "monthly", priority: 0.7 },
  { path: "/about/about", changeFrequency: "yearly", priority: 0.6 },
  { path: "/connect", changeFrequency: "monthly", priority: 0.7 },
  { path: "/integrations", changeFrequency: "weekly", priority: 0.7 },
  { path: "/agents", changeFrequency: "weekly", priority: 0.6 },
] as const;

/* One page follows a switch on the server. */
export const revalidate = 60;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const offer = await readPublicOffer().catch(() => null);
  const listed = offer?.aiPlans?.length
    ? [...pages, { path: PAYING_FOR_AI_PATH, changeFrequency: "monthly", priority: 0.6 } as const]
    : pages;
  return listed.map(({ path, changeFrequency, priority }) => ({
      url: new URL(path, SITE_URL).toString(),
      changeFrequency,
      priority,
    }));
}
