import type { Metadata } from "next";

import { SharedThread } from "@/components/share/shared-thread";
import { ShareAccessGate } from "@/components/team/access-gate-connected";
import { WarmMessages } from "@/components/thread/thread-view";
import { publicPageMetadata } from "@/lib/seo";

/* The public read-only page for a shared conversation. Lives outside the
   (shell) group on purpose: no sidebar, no composer, no auth — the share
   token is the only gate, and the client component talks straight to the
   public getSharedThread query. The real title lands client-side once the
   payload answers; the server only knows the token. */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shareId: string }>;
}): Promise<Metadata> {
  const { shareId } = await params;
  return publicPageMetadata({
    title: "Shared on FES AI",
    description: "A conversation shared from FES AI.",
    path: `/share/${shareId}`,
    unlisted: true,
  });
}

export default async function SharePage({
  params,
}: {
  params: Promise<{ shareId: string }>;
}) {
  const { shareId } = await params;
  return (
    <>
      <WarmMessages />
      <ShareAccessGate>
        <SharedThread shareId={shareId} />
      </ShareAccessGate>
    </>
  );
}
