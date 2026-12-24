"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthenticateWithRedirectCallback, useAuth } from "@clerk/nextjs";
import { IconLoader2 } from "@tabler/icons-react";

import { forgetReturnTo, readReturnTo } from "@/components/auth/return-to";
import { FesLogo } from "@/components/fes-logo";

/* Where Google (or any future SSO provider) drops the user after consent.
   Clerk lands here two ways: with a session already made (nothing left to
   do) or with a sign-in or sign-up still to finish. Either way the person
   goes back to the page they left, read from this tab's storage. */
type Landing = { to: string; signedIn: boolean };

export default function SSOCallbackPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();
  const [landing, setLanding] = useState<Landing | null>(null);

  /* Decide once, on Clerk's first load: a session arriving later is the
     callback's own handshake finishing, and it navigates by itself. Clerk
     only loads in the browser, so `window` is there by now. */
  if (isLoaded && !landing) {
    setLanding({ to: readReturnTo(window.location.origin), signedIn: Boolean(isSignedIn) });
  }

  useEffect(() => {
    if (!landing) return;
    forgetReturnTo();
    if (landing.signedIn) router.replace(landing.to);
  }, [landing, router]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 rounded-xl bg-popover px-6 py-10 ring-1 ring-border">
        <FesLogo size={36} />
        <div className="flex flex-col items-center gap-1 text-center">
          <h1 className="text-lg font-semibold tracking-tight">
            Signing you in
          </h1>
          <p className="text-sm text-muted-foreground">
            Hang tight, finishing up your sign in…
          </p>
        </div>
        <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
      </div>
      {landing && !landing.signedIn && (
        <AuthenticateWithRedirectCallback
          signInForceRedirectUrl={landing.to}
          signUpForceRedirectUrl={landing.to}
        />
      )}
    </div>
  );
}
