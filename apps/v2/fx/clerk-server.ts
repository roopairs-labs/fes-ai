/* Stand-in for @clerk/nextjs/server: the proxy runs, nobody is signed in on
   the server, and the client double decides the rest. */
import { NextResponse } from "next/server";

type Handler = (
  auth: () => Promise<{ userId: string | null }>,
  request: unknown,
  event: unknown,
) => unknown;

export function clerkMiddleware(handler?: Handler) {
  return async (request: unknown, event: unknown) => {
    if (!handler) return NextResponse.next();
    const result = await handler(async () => ({ userId: null }), request, event);
    return result ?? NextResponse.next();
  };
}
