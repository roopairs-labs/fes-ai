import type { Metadata } from "next";

import { SITE_NAME } from "@/lib/site";

export { SITE_NAME, SITE_URL } from "@/lib/site";
export const DEFAULT_TITLE = "FES AI · Your AI FM for restaurant equipment";
export const DEFAULT_DESCRIPTION =
  "Your free AI facility manager for restaurant equipment. Troubleshoot problems and find Service Companies, manufacturers, reps, dealers and parts near you.";
export const OG_IMAGE_PATH = "/fes-ai-og.png";

export type SocialImage = {
  url: string;
  width: number;
  height: number;
  alt: string;
};

export function publicPageMetadata({
  title,
  description = DEFAULT_DESCRIPTION,
  path,
  image,
}: {
  title: string;
  description?: string;
  path: string;
  /** A card of the page's own; the site-wide one otherwise. */
  image?: SocialImage;
}): Metadata {
  const card: SocialImage = image ?? {
    url: OG_IMAGE_PATH,
    width: 1200,
    height: 630,
    alt: title,
  };
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: SITE_NAME,
      title,
      description,
      url: path,
      images: [card],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: card.url, alt: card.alt }],
    },
  };
}
