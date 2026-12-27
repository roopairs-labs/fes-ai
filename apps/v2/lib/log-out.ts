import type { useClerk } from "@clerk/nextjs";

import { forgetSaved } from "./last-person";

type Clerk = Pick<ReturnType<typeof useClerk>, "client" | "signOut">;

/** Signs them out, empties what they saved in this browser and opens `address`
 *  as a new page, which drops everything this one has in memory. Throws while
 *  they are still signed in, and then nothing has been emptied. */
export async function logOut(clerk: Clerk, address: string): Promise<void> {
  /* Without a connection Clerk calls a sign-out done and tells no one. */
  if (navigator.onLine === false) throw new Error("There is no connection to sign out with.");
  /* Given something to call, Clerk doesn't go to another page by itself. */
  await clerk.signOut(() => {});
  if (clerk.client?.signedInSessions.length) throw new Error("The connection went before Clerk heard.");

  forgetSaved();
  /* Back can bring this page out of the browser's memory, as it was. */
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) window.location.reload();
  });
  window.location.replace(address);
}
