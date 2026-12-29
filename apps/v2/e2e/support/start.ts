/* Runs the app signed in, on this machine only: stand-ins for every outside
   service, a local Convex backend with the repo's functions, and a production
   build of the web app. Playwright starts it for `bun run test:e2e`. Start it
   by hand to click through the app: `bun e2e/support/start.ts` in apps/v2.
   Set E2E_SKIP_BUILD to serve the build that is already there,
   E2E_INVITE_EMAIL=on to have invites emailed, to a stand-in for Resend,
   E2E_AI_PLANS=on to let people connect an AI plan, from a made-up provider,
   E2E_OWN_KEYS=on to let people save OpenAI and Anthropic keys, checked by
   stand-ins, E2E_COMPANY_KEY=on to let an owner save a workspace key, and
   E2E_FES_DATA=on to switch FES Data on, answered from the contract's made-up
   examples. */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startBackend } from "./backend";
import { startOutside } from "./outside";
import { baseURL, CLERK_HOST, CONVEX_SITE_URL, CONVEX_URL, OUTSIDE_URL } from "./server";

const WEB_ENV = {
  ...process.env,
  /* Assembled here so that nothing key-shaped sits in a public repo. "live"
     because with a test key Clerk first redirects a signed-out visitor to
     its own host. */
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${btoa(`${CLERK_HOST}$`)}`,
  CLERK_SECRET_KEY: ["sk", "live", "e2e"].join("_"),
  CLERK_API_URL: OUTSIDE_URL,
  NEXT_PUBLIC_CLERK_JS_URL: `${OUTSIDE_URL}/clerk.js`,
  NEXT_PUBLIC_CLERK_UI_URL: `${OUTSIDE_URL}/clerk.js`,
  NEXT_PUBLIC_CONVEX_URL: CONVEX_URL,
  NEXT_PUBLIC_CONVEX_SITE_URL: CONVEX_SITE_URL,
  NEXT_PUBLIC_SITE_URL: baseURL,
  NEXT_TELEMETRY_DISABLED: "1",
  /* Empty, so that a developer's own .env.local cannot send test traffic to
     the real analytics and logs, or sign every visitor in as the demo user. */
  AXIOM_TOKEN: "",
  FES_DEMO_USER_ID: "",
  NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "",
};

/** Runs a command to its end, or for as long as this script lives. */
function run(command: string, ...args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    spawn(command, args, { env: WEB_ENV, stdio: "inherit" })
      .once("error", reject)
      .once("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} exited with ${code}`)),
      );
  });
}

const folder = mkdtempSync(join(tmpdir(), "fes-ai-e2e-"));
const { certificate } = await startOutside(folder);
await Promise.all([
  startBackend({ folder, certificate }),
  process.env.E2E_SKIP_BUILD ? undefined : run("bun", "run", "build"),
]);
console.log(`Backend log and Convex CLI settings: ${folder}\nOpen ${baseURL}/?as=owner to use the app signed in.`);
await run("bunx", "next", "start", "--port", new URL(baseURL).port);
