/* Test mode signs every visitor in as one shared demo user (FES_DEMO_USER_ID,
   see app/try/route.ts and proxy.ts). That is fine on a tester's laptop or a
   preview link and never fine on the real site: everyone would share one
   account and see each other's chats.

   No imports on purpose: next.config.ts loads this file at build time, before
   path aliases or Next itself are around. */

type Env = Record<string, string | undefined>;

/** A production build running as the live production deployment. Both flags
 *  must agree: a local `next start` sets NODE_ENV=production too, and a
 *  Vercel preview runs with VERCEL_ENV=preview. */
export function isProductionDeployment(env: Env): boolean {
  return env.NODE_ENV === "production" && env.VERCEL_ENV === "production";
}

function configuredDemoUserId(env: Env): string | null {
  const id = env.FES_DEMO_USER_ID?.trim();
  return id ? id : null;
}

/** Why this environment must not run, or null when it is fine. */
export function demoModeProblem(env: Env): string | null {
  if (!configuredDemoUserId(env) || !isProductionDeployment(env)) return null;
  return (
    "FES_DEMO_USER_ID is set on a production deployment (NODE_ENV=production, " +
    "VERCEL_ENV=production). It signs every visitor in as one shared account. " +
    "Remove it from the Production environment and redeploy."
  );
}

/** Throws when the shared demo user is configured in production. Called
 *  from next.config.ts so the build fails and the bad deployment never goes
 *  live; the previous deployment keeps serving. */
export function assertNoDemoUserInProduction(env: Env): void {
  const problem = demoModeProblem(env);
  if (problem) throw new Error(problem);
}

/** The demo user to sign visitors in as, or null when test mode is off.
 *  Always null in production, even if the variable slipped in after the
 *  build: /try and the signed-out redirect then simply don't run. */
export function demoUserId(env: Env): string | null {
  if (isProductionDeployment(env)) return null;
  return configuredDemoUserId(env);
}

/* Paths a signed-out visitor reaches as they are, even in test mode: the
   sign-in flow itself, APIs, shared links, and public pages like /connect
   that must read the same signed in or out. Team beta invite links and the
   request-access page must sign in as the real invitee, never the shared
   test user. */
const DEMO_SKIP =
  /^\/(try|sso-callback|api|_next|share|doc|visual|artifact-frame|mermaid-frame|connect|invite|host-sign-in|request-access)(\/|$)/;

/** True when test mode should leave this path alone instead of sending a
 *  signed-out visitor through /try. */
export function skipsDemoSignIn(pathname: string): boolean {
  return DEMO_SKIP.test(pathname);
}
