import { readPublicOffer } from "@/lib/public-offer";

import { AuthFrame } from "./auth-frame";

/* Built with the answer, and checked again every minute: a line that popped
   in after the form would push it around. */
export const revalidate = 60;

export default async function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  /* Signing in never depends on this answer. */
  const offer = await readPublicOffer().catch(() => null);
  return <AuthFrame aiPlans={offer?.aiPlans ?? []}>{children}</AuthFrame>;
}
