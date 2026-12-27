import type { Metadata } from "next";

import { publicPageMetadata, SITE_NAME } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: `Sign in · ${SITE_NAME}`,
  path: "/sign-in",
});

/* The layout draws the form; this file claims the URL and names the page. */
export default function SignInPage() {
  return null;
}
