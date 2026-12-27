import type { Metadata } from "next";

import { MarketingShell } from "@/components/marketing/marketing-shell";
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE } from "@/lib/seo";

export const metadata: Metadata = {
  title: {
    default: DEFAULT_TITLE,
    template: "%s · FES AI",
  },
  description: DEFAULT_DESCRIPTION,
};

export default function AboutLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <MarketingShell>{children}</MarketingShell>;
}
