"use client";

import { useAuth, useSignIn } from "@clerk/nextjs";
import { IconLoader2 } from "@tabler/icons-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

import { FesLogo } from "@/components/fes-logo";

function Accept() {
  const params = useSearchParams();
  const router = useRouter();
  const { signIn } = useSignIn();
  const { isLoaded, isSignedIn } = useAuth();
  const started = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isLoaded || started.current) return;
    if (isSignedIn) {
      router.replace("/");
      return;
    }
    const ticket = params.get("ticket");
    if (!ticket || !signIn) return;
    started.current = true;
    void (async () => {
      const { error } = await signIn.ticket({ ticket });
      if (error) return setFailed(true);
      const done = await signIn.finalize();
      if (done.error) return setFailed(true);
      router.replace("/");
    })();
  }, [isLoaded, isSignedIn, params, router, signIn]);

  return (
    <div className="flex flex-col items-center gap-1 text-center">
      <h1 className="text-lg font-medium tracking-tight">
        {failed ? "That test link expired" : "Opening FES AI"}
      </h1>
      <p className="text-sm text-muted-foreground">
        {failed ? (
          <a className="underline" href="/try">
            Get a fresh one
          </a>
        ) : (
          "Signing you in as the shared test user…"
        )}
      </p>
    </div>
  );
}

export default function TryAcceptPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 rounded-xl bg-popover px-6 py-10 ring-1 ring-border">
        <FesLogo size={36} />
        <Suspense>
          <Accept />
        </Suspense>
        <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
      </div>
    </div>
  );
}
