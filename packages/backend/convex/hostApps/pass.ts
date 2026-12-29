import type { HostApp } from "./config";
import { type Expected, isName, readSigned, type Refusal } from "./signed";

/* A sign-in pass: what a host app signs so that one of its users can open FES AI. */

export const PASS_TYPE = "fes-host-sign-in+jwt";
export const MAX_PASS_SECONDS = 30;

export type Pass = {
  ok: true;
  app: HostApp;
  hostUserId: string;
  company: string;
  passId: string;
  issuedAt: number;
  expiresAt: number;
};

export async function checkPass(
  pass: string,
  expected: Required<Omit<Expected, "type" | "maxSeconds">>,
): Promise<Pass | Refusal> {
  const signed = await readSigned(pass, { ...expected, type: PASS_TYPE, maxSeconds: MAX_PASS_SECONDS });
  if (!signed.ok) return signed;
  const { app, claims, id: passId, issuedAt, expiresAt } = signed;
  const { sub: hostUserId, company } = claims;
  if (!isName(hostUserId) || !isName(company)) return { ok: false, why: "malformed", issuer: app.issuer };
  return { ok: true, app, hostUserId, company, passId, issuedAt, expiresAt };
}
