import type { Metadata } from "next";
import { publicPageMetadata } from "@/lib/seo";

/* The Agents face is rendered by the shell layout (always mounted, so the
   page slide can animate); this route just claims /agents and sets the tab
   title. */

export const metadata: Metadata = publicPageMetadata({
  title: "Agents · FES AI",
  description:
    "Saved FES AI helpers for restaurant equipment: troubleshooting, finding Service Companies, warranty checks and parts.",
  path: "/agents",
});

export default function AgentsPage() {
  return null;
}
