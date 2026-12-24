import type { Metadata } from "next";

import { SITE_NAME } from "@/lib/site";

/* Team beta: members, invites and access requests. The shell layout renders this face (app/(shell)/layout.tsx); the route
   only claims the URL and keeps it out of search engines. Private team
   pages are not in the sitemap. */

export const metadata: Metadata = {
  title: `Team · ${SITE_NAME}`,
  robots: { index: false, follow: false },
};

export default function TeamPage() {
  return null;
}
