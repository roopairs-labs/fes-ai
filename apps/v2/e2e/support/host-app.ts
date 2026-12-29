import { internal } from "@whirl/backend/convex/_generated/api";
import { acmeJobs, goodClaims, ISSUER, makeKeys, noticeClaims, signPass } from "@whirl/backend/convex/hostApps/hostApp.fixtures";
import { NOTICE_TYPE } from "@whirl/backend/convex/hostApps/notice";
import { getFunctionName } from "convex/server";

import { baseURL, CONVEX_SITE_URL, CONVEX_URL, OUTSIDE_URL } from "./server";

/* Acme Jobs, an app of its own whose users may open FES AI. Its page has one
   button, which posts a pass for whoever is signed in there. */

const { privateKey, publicKey } = await makeKeys();
const stranger = await makeKeys();

/** What the backend has in FES_HOST_APPS. */
export const HOST_APPS = JSON.stringify([acmeJobs(OUTSIDE_URL, publicKey)]);

export type PassOptions = {
  /** Who is signed in at Acme Jobs. */
  sub: string;
  /** Anything in the pass that should be different. */
  claims?: object;
  /** Signed by someone who isn't Acme Jobs. */
  forged?: boolean;
};

export async function makePass({ sub, claims, forged }: PassOptions): Promise<string> {
  return await signPass(forged ? stranger.privateKey : privateKey, { ...goodClaims(baseURL, sub), company: sub, ...claims });
}

/** Acme's server tells ours that AI is on or off in a company. Each person here
 *  has a company of their own, called the same as they are. */
export async function sendNotice({ company, ai }: { company: string; ai: "on" | "off" }): Promise<Response> {
  const notice = await signPass(privateKey, noticeClaims(baseURL, ai, { company }), { alg: "ES256", typ: NOTICE_TYPE });
  return await fetch(`${CONVEX_SITE_URL}/host-apps/notice`, { method: "POST", body: notice });
}

/** A new pass on every opening, unless the address brings one along. */
export async function hostAppPage(url: URL): Promise<Response> {
  const pass = url.searchParams.get("pass") ?? (await makePass({ sub: url.searchParams.get("sub") ?? "" }));
  const page = `<!doctype html><html lang="en"><title>Acme Jobs</title><h1>Acme Jobs</h1>
<form method="post" action="${baseURL}/host-sign-in"><input type="hidden" name="pass" value="${pass}">
<button>Open FES AI</button></form></html>`;
  return new Response(page, { headers: { "Content-Type": "text/html" } });
}

let adminKey = "";
/** Links are made by hand in production, with the backend's own key. */
export const useAdminKey = (key: string) => void (adminKey = key);

export async function linkHostUser(person: { hostUserId: string; userId: string }): Promise<void> {
  const response = await fetch(`${CONVEX_URL}/api/mutation`, {
    method: "POST",
    headers: { Authorization: `Convex ${adminKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      path: getFunctionName(internal.hostApps.links.link),
      args: { issuer: ISSUER, ...person },
      format: "json",
    }),
  });
  const answer = await response.json();
  if (answer.status !== "success") throw new Error(`The link wasn't made: ${JSON.stringify(answer)}`);
}
