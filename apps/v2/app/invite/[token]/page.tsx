import type { Metadata } from "next";

import { InviteAccept } from "@/components/team/invite-accept";
import { SITE_NAME } from "@/lib/site";

/* A team beta invite link. Outside the shell on purpose: the invitee isn't
   a member yet, so the shell's gate would only show them the request form.
   Never indexed; the token is the secret. */

export const metadata: Metadata = {
  title: `Team invite · ${SITE_NAME}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <InviteAccept token={token} />;
}
