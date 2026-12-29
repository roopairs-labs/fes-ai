import { readOwnWaysToPay } from "@/lib/public-offer";

import { AuthFrame } from "./auth-frame";

/* Built with the answer, and checked again every minute: a line that popped
   in after the form would push it around. */
export const revalidate = 60;

export default function AuthLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  /* Not awaited: only the line about plans waits for it, never the forms. */
  const aiPlans = readOwnWaysToPay().then((own) => own.aiPlans, () => []);
  return <AuthFrame aiPlans={aiPlans}>{children}</AuthFrame>;
}
