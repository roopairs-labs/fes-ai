import {
  decryptBoundSecret,
  encryptBoundSecret,
  isKeyringConfigured,
} from "../inference/crypto";
import type { PlanTokens } from "./providers";
import type { PlanOwner, SealedTokens } from "./tables";

/* The only place that encrypts or decrypts a plan's secrets. Each cipher is
   bound to its person, provider and use, so a row copied to someone else, or
   a refresh token put where an access token goes, doesn't open. */

type PlanSecret = "access" | "refresh" | "device";

const boundTo = ({ userId, provider }: PlanOwner, secret: PlanSecret) =>
  JSON.stringify([userId, provider, secret]);

export const canStorePlans = () => isKeyringConfigured("aiPlans");

export const seal = (owner: PlanOwner, secret: PlanSecret, plain: string) =>
  encryptBoundSecret(plain, "aiPlans", boundTo(owner, secret));

export const unseal = (owner: PlanOwner, secret: PlanSecret, cipher: string) =>
  decryptBoundSecret(cipher, "aiPlans", boundTo(owner, secret));

export async function sealTokens(owner: PlanOwner, tokens: PlanTokens): Promise<SealedTokens> {
  const { accessToken, refreshToken, expiresAt } = tokens;
  return {
    accessTokenCipher: await seal(owner, "access", accessToken),
    ...(refreshToken === undefined
      ? {}
      : { refreshTokenCipher: await seal(owner, "refresh", refreshToken) }),
    expiresAt,
  };
}
