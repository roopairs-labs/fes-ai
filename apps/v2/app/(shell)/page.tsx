import type { Metadata } from "next";

import { DEFAULT_TITLE, publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: DEFAULT_TITLE,
  path: "/",
});

/* The home face is rendered by the shell layout (always mounted, so the
   page slide can animate); this file just claims the URL. */
export default function Home() {
  return null;
}
