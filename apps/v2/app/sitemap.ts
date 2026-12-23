import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/seo";

const pages = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/pricing", changeFrequency: "monthly", priority: 0.9 },
  { path: "/platinum", changeFrequency: "monthly", priority: 0.7 },
  { path: "/about", changeFrequency: "monthly", priority: 0.9 },
  { path: "/about/features", changeFrequency: "monthly", priority: 0.8 },
  { path: "/about/developers", changeFrequency: "monthly", priority: 0.7 },
  { path: "/about/pricing", changeFrequency: "monthly", priority: 0.7 },
  { path: "/about/about", changeFrequency: "yearly", priority: 0.6 },
  { path: "/connect", changeFrequency: "monthly", priority: 0.7 },
  { path: "/integrations", changeFrequency: "weekly", priority: 0.7 },
  { path: "/agents", changeFrequency: "weekly", priority: 0.6 },
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  return pages.map(({ path, changeFrequency, priority }) => ({
      url: new URL(path, SITE_URL).toString(),
      changeFrequency,
      priority,
    }));
}
