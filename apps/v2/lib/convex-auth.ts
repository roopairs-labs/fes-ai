"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@clerk/nextjs";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";

export const ASK_AGAIN_MS = 2_000;

type Auth = ReturnType<typeof useAuth>;

/** Clerk was reached and said no. 429 only says to come back later. */
const refused = (error: unknown) =>
  isClerkAPIResponseError(error) && error.status < 500 && error.status !== 429;

/** Ends early, timer and all, when nobody is waiting any more. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });

/** Clerk's `useAuth`, for Convex. Convex takes "no token" to mean signed out:
 *  it drops the person for good and sends what they had waiting as nobody. A
 *  failed request to Clerk ends up as no token too, so this keeps asking until
 *  Clerk answers. */
export function useAuthForConvex(): Auth {
  const auth = useAuth();
  /* A wait belongs to one session. It ends when that does, or with the page. */
  const wait = useRef<AbortController>(null);
  useEffect(
    () => () => {
      wait.current?.abort();
      wait.current = null;
    },
    [auth.sessionId],
  );

  const getToken: Auth["getToken"] = async (options) => {
    const { signal } = (wait.current ??= new AbortController());
    while (!signal.aborted) {
      try {
        const token = await auth.getToken(options);
        if (!signal.aborted) return token;
      } catch (error) {
        if (refused(error)) throw error;
        if (!signal.aborted) await pause(ASK_AGAIN_MS, signal);
      }
    }
    return null;
  };
  return { ...auth, getToken };
}
