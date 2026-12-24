import type { Metadata } from "next";

import { SITE_NAME } from "@/lib/site";

/* The private beta's request form for signed-in people not yet on a team. The shell layout renders this face (app/(shell)/layout.tsx); the route
   only claims the URL and keeps it out of search engines. Private team
   pages are not in the sitemap. */

export const metadata: Metadata = {
  title: `Request access · ${SITE_NAME}`,
  robots: { index: false, follow: false },
};

export default function RequestAccessPage() {
  return null;
}
