import type { Metadata } from "next";

import { SharedDocument } from "@/components/share/shared-document";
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
    description: "A document written with FES AI.",
    path: `/doc/${shortId}`,
    unlisted: true,
  });
}

export default async function DocPage({
  params,
}: {
  params: Promise<{ shortId: string }>;
}) {
  const { shortId } = await params;
  return (
    <ShareAccessGate>
      <SharedDocument shortId={shortId} />
    </ShareAccessGate>
  );
}
