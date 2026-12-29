"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { AnimatePresence, motion } from "motion/react";

import { stepMotion } from "@/components/auth/bits";
import { SignInPanel } from "@/components/auth/sign-in-panel";
import { SignUpPanel } from "@/components/auth/sign-up-panel";
import { FesLogo } from "@/components/fes-logo";
import { GateError, GateLoading } from "@/components/team/access-gate";
import { ME_TIMEOUT_MS } from "@/lib/team-access";

/* The dialog's forms on pages of their own, for people who type or bookmark
   the address. The frame is the layout for both pages, so going from one to
   the other swaps the form and keeps the card in place. */
export function AuthFrame({
  children,
  aiPlans,
}: {
  children: ReactNode;
  aiPlans: Promise<AiPlanProvider[]>;
}) {
  const signingUp = usePathname() === "/sign-up";
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();
  const goHome = () => router.replace("/");

  /* Nothing below works until Clerk has loaded, so say so if it never does. */
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), ME_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    if (isSignedIn) router.replace("/");
  }, [isSignedIn, router]);

  if (!isLoaded && timedOut) return <GateError onRetry={() => window.location.reload()} />;
  if (!isLoaded || isSignedIn) return <GateLoading />;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm rounded-xl bg-popover p-6 text-popover-foreground ring-1 ring-border">
        <h1 className="mx-auto mb-5 w-fit pt-1">
          <Link href="/" aria-label="FES AI home" className="block rounded-md">
            <FesLogo size={36} />
          </Link>
        </h1>
        <AnimatePresence mode="wait" initial={false}>
          {signingUp ? (
            <motion.div key="sign-up" {...stepMotion}>
              <SignUpPanel onSwitch={() => router.push("/sign-in")} onDone={goHome} aiPlans={aiPlans} />
            </motion.div>
          ) : (
            <motion.div key="sign-in" {...stepMotion}>
              <SignInPanel onSwitch={() => router.push("/sign-up")} onDone={goHome} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {children}
    </main>
  );
}
