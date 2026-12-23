import { NextResponse } from "next/server";

import { demoUserId } from "@/lib/demo-mode";

/* Test-only shortcut: /try signs the visitor in as one shared demo user, so
   testers can open a link and start chatting with no account. It runs only
   when FES_DEMO_USER_ID is set, and never on the production deployment
   (lib/demo-mode.ts; the build fails there too). Clerk mints a one-time
   sign-in ticket that expires in 10 minutes. */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const demoUser = demoUserId(process.env);
  const secret = process.env.CLERK_SECRET_KEY;
  // Behind a tunnel or proxy, request.url says localhost; use the public host.
  const fwdHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const fwdProto = request.headers.get("x-forwarded-proto") ?? "https";
  const origin = fwdHost
    ? `${fwdHost.startsWith("localhost") ? "http" : fwdProto}://${fwdHost}`
    : new URL(request.url).origin;
  if (!demoUser || !secret) {
    return NextResponse.redirect(new URL("/", origin));
  }
  const res = await fetch("https://api.clerk.com/v1/sign_in_tokens", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ user_id: demoUser, expires_in_seconds: 600 }),
    cache: "no-store",
  });
  if (!res.ok) {
    return NextResponse.redirect(new URL("/", origin));
  }
  const { token } = (await res.json()) as { token?: string };
  if (!token) return NextResponse.redirect(new URL("/", origin));
  const accept = new URL("/try/accept", origin);
  accept.searchParams.set("ticket", token);
  return NextResponse.redirect(accept);
}
