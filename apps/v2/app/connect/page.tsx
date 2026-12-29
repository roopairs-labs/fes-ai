import type { Metadata } from "next";

import { ConnectContent } from "@/components/connect/connect-content";
import { MarketingShell } from "@/components/marketing/marketing-shell";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata({
  title: "Use FES in ChatGPT or Claude · FES AI",
  description:
    "Add the FES Directory to ChatGPT or Claude and find Service Companies, manufacturers, reps and parts near you. Read-only, public data, no login.",
  path: "/connect",
});

/* The menu has a link that follows a switch on the server. */
export const revalidate = 60;

export default function ConnectPage() {
  return (
    <MarketingShell>
      <ConnectContent />
    </MarketingShell>
  );
}
