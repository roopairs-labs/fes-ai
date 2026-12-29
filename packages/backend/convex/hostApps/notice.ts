import type { HostApp } from "./config";
import { type Expected, isName, readSigned, type Refusal } from "./signed";

/* A notice: what a host app's server signs to say whether AI is on or off in one
   of its companies. */

export const NOTICE_TYPE = "fes-host-notice+jwt";
export const MAX_NOTICE_SECONDS = 5 * 60;

export type Notice = {
  ok: true;
  app: HostApp;
  company: string;
  ai: "on" | "off";
  /** When that was so, by the host app's clock. */
  at: number;
};

export async function checkNotice(
  notice: string,
  expected: Omit<Expected, "type" | "maxSeconds" | "origin">,
): Promise<Notice | Refusal> {
  const signed = await readSigned(notice, { ...expected, type: NOTICE_TYPE, maxSeconds: MAX_NOTICE_SECONDS });
  if (!signed.ok) return signed;
  const { app, claims, issuedAt } = signed;
  const { company, ai, at } = claims;
  /* A time still to come would outweigh every notice until then. `iat` is in
     whole seconds. */
  const isPast = typeof at === "number" && Number.isSafeInteger(at) && at > 0 && at < issuedAt + 1000;
  if (!isName(company) || (ai !== "on" && ai !== "off") || !isPast) {
    return { ok: false, why: "malformed", issuer: app.issuer };
  }
  return { ok: true, app, company, ai, at };
}
