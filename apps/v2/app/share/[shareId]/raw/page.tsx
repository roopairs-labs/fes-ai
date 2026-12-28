import type { Metadata } from "next";

import { SharedTranscript } from "@/components/share/shared-transcript";
import { ShareAccessGate } from "@/components/team/access-gate-connected";
import { publicPageMetadata } from "@/lib/seo";

/* The raw markdown transcript of a shared conversation — same public
   token gate as /share/{shareId}, different clothes: one selectable
   markdown document instead of the rendered thread. */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shareId: string }>;
}): Promise<Metadata> {
  const { shareId } = await params;
  return publicPageMetadata({
    title: "Transcript · Shared on FES AI",
    description: "The raw markdown transcript of a conversation shared from FES AI.",
    path: `/share/${shareId}/raw`,
    unlisted: true,
  });
}

export default async function SharedTranscriptPage({
  params,
}: {
  params: Promise<{ shareId: string }>;
}) {
  const { shareId } = await params;
  return (
    <ShareAccessGate>
      <SharedTranscript shareId={shareId} />
    </ShareAccessGate>
  );
}
