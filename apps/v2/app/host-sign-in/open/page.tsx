import type { Metadata } from "next";

import { SITE_NAME } from "@/lib/site";
import { HostSignIn } from "./host-sign-in";

/* Where someone lands who opened FES AI from a host app (../route.ts). Outside
   the shell: they may not be signed in yet. */

export const metadata: Metadata = {
  title: `Signing in · ${SITE_NAME}`,
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function HostSignInPage({ searchParams }: { searchParams: Promise<{ refused?: string }> }) {
  const { refused } = await searchParams;
  return <HostSignIn refused={refused === undefined ? null : refused === "wait" ? "wait" : "refused"} />;
}
