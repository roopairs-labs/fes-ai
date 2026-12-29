"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSignIn, useUser } from "@clerk/nextjs";
import { api } from "@whirl/backend/convex/_generated/api";
import { useConvexAuth, useMutation } from "convex/react";

import { dropOffer, seeOffer, takeTicket, type Offer } from "@/lib/host-app/ticket";
import { SignOutContext } from "@/lib/team-context";
import { HostSignInCard, type HostSignInFace } from "./host-sign-in-card";

const PAGE = "/host-sign-in/open";

/** Signs in whoever a host app sent here, and has our backend tie the session to
 *  that app before anything else opens. Someone else who is signed in is asked
 *  first, and stays signed in until they say so. */
export function HostSignIn({ refused }: { refused: "refused" | "wait" | null }) {
  const router = useRouter();
  const { isLoaded, user } = useUser();
  const { signIn } = useSignIn();
  const { isAuthenticated } = useConvexAuth();
  const begin = useMutation(api.hostApps.sessions.begin);
  const { leaving, signOut, stay } = useContext(SignOutContext);
  const [offer, setOffer] = useState<Offer | null>();
  const [problem, setProblem] = useState<HostSignInFace | null>(refused);
  /** The step that has begun. Each runs once. */
  const started = useRef<"sign in" | "begin" | null>(null);

  useEffect(() => {
    if (refused) return;
    let here = true;
    seeOffer().then(
      (found) => here && setOffer(found),
      () => here && setProblem("unreachable"),
    );
    return () => {
      here = false;
    };
  }, [refused]);

  /* While someone is being signed out, Clerk already shows nobody. */
  const ready = isLoaded && leaving === "no" && !problem && offer !== undefined;
  const someoneElse = Boolean(offer && user && user.id !== offer.userId);
  const step = !ready || someoneElse ? null : user ? "begin" : "sign in";

  useEffect(() => {
    if (step !== "sign in" || !signIn || started.current) return;
    started.current = step;
    void (async () => {
      const ticket = offer && !offer.taken ? await takeTicket().catch(() => null) : null;
      if (!offer || !ticket) return setProblem("refused");
      const { error } = await signIn.ticket({ ticket });
      if (error) return setProblem("refused");
      /* Their account asks for a code, which the sign-in page can do. */
      if (signIn.status !== "complete") return setProblem("second_step");
      setOffer({ ...offer, taken: true });
      const done = await signIn.finalize();
      if (done.error) return setProblem("refused");
    })().catch(() => setProblem("refused"));
  }, [step, offer, signIn]);

  useEffect(() => {
    if (step !== "begin" || started.current === step) return;
    /* Coming back to this page later finds no offer. */
    if (!offer) return router.replace("/");
    if (!isAuthenticated) return;
    started.current = step;
    const { arrival, taken } = offer;
    void (async () => {
      const answer = await begin({ arrival, fresh: taken });
      /* The ticket is still there for the page after this one. */
      if (answer === "sign in again" && !taken) return signOut(PAGE);
      await dropOffer().catch(() => null);
      if (answer === "ready") return router.replace("/");
      /* A session that belongs to no sign-in of ours can't stay. */
      if (taken) return signOut(`${PAGE}?refused=yes`);
      setProblem("refused");
    })().catch(() => (taken ? signOut(`${PAGE}?refused=yes`) : setProblem("refused")));
  }, [step, offer, isAuthenticated, begin, router, signOut]);

  const keepAccount = async () => {
    await dropOffer().catch(() => null);
    router.replace("/");
  };

  const face: HostSignInFace =
    leaving === "refused" ? "still_signed_in" : (problem ?? (ready && someoneElse ? "someone_else" : "signing_in"));

  return (
    <HostSignInCard
      face={face}
      app={offer?.app}
      accountEmail={user?.primaryEmailAddress?.emailAddress}
      signedIn={Boolean(user)}
      onSwitch={() => signOut(PAGE)}
      onKeep={() => void keepAccount()}
      onRetry={() => (leaving === "refused" ? stay() : window.location.reload())}
      onHome={() => router.replace("/")}
      onSignIn={() => router.replace("/sign-in")}
    />
  );
}
