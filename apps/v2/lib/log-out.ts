import type { useClerk } from "@clerk/nextjs";

import { forgetSaved } from "./last-person";

type Clerk = Pick<ReturnType<typeof useClerk>, "client" | "signOut">;

/** Signs them out, empties what they saved in this browser and opens `address`
 *  as a new page, which drops everything this one has in memory. Throws while
 *  they are still signed in, and then nothing has been emptied. */
export async function logOut(clerk: Clerk, address: string): Promise<void> {
  /* Without a connection Clerk calls a sign-out done and tells no one. */
  if (navigator.onLine === false) throw new Error("There is no connection to sign out with.");

  const leave = () => {
    if (clerk.client?.signedInSessions.length) throw new Error("The connection went before Clerk heard.");
    forgetSaved();
    /* Back can bring this page out of the browser's memory, as it was. */
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) window.location.reload();
    });
    /* They are signed out, so there is nothing to stay for. Something still on
       its way to our server would have the browser ask "Leave site?". */
    window.addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    });
    window.location.replace(address);
    /* Once this is done, Clerk has Next ask for this page again. Safari cuts
       that off, and Next then loads this page instead of the next one. */
    return new Promise<never>(() => {});
  };

  await clerk.signOut(leave);
  /* Clerk had nobody left to sign out, so it didn't call. */
  await leave();
}
