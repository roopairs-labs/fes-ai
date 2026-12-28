import type { Metadata } from "next";

import { SharedVisual } from "@/components/share/shared-visual";
import { ShareAccessGate } from "@/components/team/access-gate-connected";
import { publicPageMetadata } from "@/lib/seo";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shortId: string }>;
}): Promise<Metadata> {
  const { shortId } = await params;
  return publicPageMetadata({
    title: "Made with FES AI",
    description: "An interactive visualization made with FES AI.",
    path: `/visual/${shortId}`,
    unlisted: true,
  });
}

export default async function VisualPage({
  params,
}: {
  params: Promise<{ shortId: string }>;
}) {
  const { shortId } = await params;
  return (
    <ShareAccessGate>
      <SharedVisual shortId={shortId} />
    </ShareAccessGate>
  );
}
