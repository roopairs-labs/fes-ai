"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import { useConvex } from "convex/react";

import { getComposerDraft } from "@/lib/composer-draft";
import { stashComposerPrefill } from "@/lib/composer-prefill";
import { forgetLastPerson, forgetSaved } from "@/lib/last-person";
import { forgetAllKeys } from "@/lib/locked/keyring";
import { logOut } from "@/lib/log-out";
import { SignOutContext, type Leaving } from "@/lib/team-context";

/** A page has one person's things in memory: their unsent message, an incognito
 *  chat, open panels. None of it has a name on it, so someone else signing in
 *  gets a new page. A session that ends empties what the browser saved and locks
 *  every opened chat. The same person coming back finds their page as it was. */
export function OnePersonPerPage({ children }: { children: ReactNode }) {
  const { isLoaded, userId } = useAuth();
  const clerk = useClerk();
  const convex = useConvex();
  const [leaving, setLeaving] = useState<Leaving>("no");
  /** Whose things are in memory. */
  const [person, setPerson] = useState<string | null>(null);
  if (isLoaded && userId && !person) setPerson(userId);
  const someoneNew = Boolean(isLoaded && userId && person && userId !== person);
  /** Whether nobody has been signed in on this page since them. */
  const gone = useRef(false);

  useLayoutEffect(() => {
    if (!isLoaded) return;
    if (userId) {
      if (!someoneNew) gone.current = false;
      /* They signed in through another tab. That one emptied the browser, and
         this one can have saved more since. */
      else if (!gone.current) forgetSaved();
      forgetLastPerson(userId);
      if (someoneNew) window.location.reload();
      return;
    }
    /* Clerk takes someone off the page before it knows whether signing out
       worked, and when it didn't, nothing of theirs may be gone. */
    if (leaving !== "no") return;
    gone.current = true;
    forgetAllKeys();
    /* They may have left in another tab. That one emptied the browser, and this
       one can have saved more since. */
    if (person) forgetSaved();
    forgetLastPerson(null, person);
  }, [isLoaded, userId, someoneNew, leaving, person]);

  const signOut = (address: string) => {
    setLeaving("asking");
    void logOut(clerk, convex, address).catch(() => setLeaving("refused"));
  };

  const stay = () => {
    /* Clerk was never asked, so they never left. */
    if (userId) return setLeaving("no");
    /* Clerk only brings them back on a new page, and their unsent message is
       in this one's memory. */
    const unsent = getComposerDraft();
    if (unsent) stashComposerPrefill(unsent);
    window.location.reload();
  };

  return (
    <SignOutContext.Provider value={{ leaving, signOut, stay }}>
      {someoneNew ? null : children}
    </SignOutContext.Provider>
  );
}
