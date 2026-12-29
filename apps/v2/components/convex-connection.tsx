"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";

import { hasUnsavedRequests } from "@/lib/background-requests";
import { answered } from "@/lib/convex-answers";
import { useAuthForConvex } from "@/lib/convex-auth";
import { hasUnsavedText } from "@/lib/unsaved-documents";

function newClient(): ConvexReactClient {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) throw new Error("Missing NEXT_PUBLIC_CONVEX_URL");
  /* Convex's own warning stays on the page after its client has closed, so
     ConvexConnection brings one that doesn't. */
  return new ConvexReactClient(url, { unsavedChangesWarning: false });
}

/** Signs a client out for good and closes it once everything asked through it
 *  has an answer. */
function retire(client: ConvexReactClient) {
  client.setAuth(async () => null);
  void answered(client).then(() => client.close());
}

/** The app's connection to Convex. Each sign-in has its own, so one that is
 *  still waiting for the last person's token can't hold up the next. */
export function ConvexConnection({ children }: { children: ReactNode }) {
  const { sessionId } = useAuth();
  const [held, setHeld] = useState(() => ({ client: newClient(), sessionId }));
  /* Undefined is Clerk not knowing yet, so nobody left. */
  if (sessionId !== undefined && sessionId !== held.sessionId) {
    setHeld({ client: held.sessionId ? newClient() : held.client, sessionId });
  }
  const { client } = held;

  const last = useRef(client);
  useEffect(() => {
    if (last.current !== client) retire(last.current);
    last.current = client;
  }, [client]);

  /* Asks before the page goes away with something unsent. A log-out opens a new
     page too, but by then there is nothing left to stay for. */
  const signingOut = sessionId === undefined && Boolean(held.sessionId);
  useEffect(() => {
    if (signingOut) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (hasUnsavedText() || hasUnsavedRequests(client.connectionState())) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [client, signingOut]);

  return (
    <ConvexProviderWithClerk client={client} useAuth={useAuthForConvex}>
      {children}
    </ConvexProviderWithClerk>
  );
}
