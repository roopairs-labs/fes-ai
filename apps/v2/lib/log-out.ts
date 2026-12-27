import type { useClerk } from "@clerk/nextjs";
import type { ConvexReactClient } from "convex/react";

import { answered } from "./convex-answers";
import { forgetSaved } from "./last-person";

type Clerk = Pick<ReturnType<typeof useClerk>, "client" | "signOut">;

/** How long a log-out waits for our server to have what was sent right before. */
const SENDING_MS = 5_000;

/** Signs them out, empties what they saved in this browser and opens `address`
 *  as a new page, which drops everything this one has in memory. Throws while
 *  they are still signed in, and then nothing has been emptied. */
export async function logOut(clerk: Clerk, convex: ConvexReactClient, address: string): Promise<void> {
  /* Without a connection Clerk calls a sign-out done and tells no one. */
  if (navigator.onLine === false) throw new Error("There is no connection to sign out with.");

  const leave = async () => {
    if (clerk.client?.signedInSessions.length) throw new Error("The connection went before Clerk heard.");
    forgetSaved();
    /* A message that is still on its way would be lost with this page. A
       connection that has closed already has nothing on its way. */
    const tooLong = new Promise((resolve) => setTimeout(resolve, SENDING_MS));
    await Promise.race([answered(convex).catch(() => {}), tooLong]);
    /* Back can bring this page out of the browser's memory, as it was. */
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) window.location.reload();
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
