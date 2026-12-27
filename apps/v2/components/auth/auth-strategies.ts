"use client";

import { useClerk } from "@clerk/nextjs";

/* Which sign-in options the Clerk instance actually has on. Production has
   Google off (password and email codes only), so the Google button must
   follow the instance's settings instead of assuming. Read from Clerk's
   loaded environment (userSettings); until it loads we don't know, and an
   unknown option stays hidden rather than offering a button that fails. */

type ProviderSettings = { enabled?: boolean; authenticatable?: boolean };
type AttributeSettings = { used_for_first_factor?: boolean; first_factors?: readonly string[] };
export type ClerkEnvironmentLike =
  | {
      userSettings?: {
        authenticatableSocialStrategies?: readonly string[];
        social?: Record<string, ProviderSettings | undefined>;
        attributes?: { email_address?: AttributeSettings; first_name?: { enabled?: boolean } };
        passwordSettings?: { min_length?: number };
      };
    }
  | null
  | undefined;

/** true or false when the environment says; null when it isn't loaded. */
export function socialStrategyEnabled(env: ClerkEnvironmentLike, strategy: string): boolean | null {
  const settings = env?.userSettings;
  if (!settings) return null;
  if (Array.isArray(settings.authenticatableSocialStrategies)) {
    return settings.authenticatableSocialStrategies.includes(strategy);
  }
  const provider = settings.social?.[strategy];
  if (!provider) return false;
  return provider.enabled === true && provider.authenticatable !== false;
}

export function showGoogleButton(env: ClerkEnvironmentLike): boolean {
  return socialStrategyEnabled(env, "oauth_google") === true;
}

/** Whether a code sent to their email is enough for someone to sign in. */
export function showEmailCode(env: ClerkEnvironmentLike): boolean {
  const email = env?.userSettings?.attributes?.email_address;
  return email?.used_for_first_factor === true && email.first_factors?.includes("email_code") === true;
}

/** The shortest password Clerk takes, so the rule on screen is the one it
 *  enforces. Clerk still refuses a short one while this is unknown. */
export function passwordMinLength(env: ClerkEnvironmentLike): number | undefined {
  return env?.userSettings?.passwordSettings?.min_length;
}

/** Re-reads on every render; the panels re-render as Clerk loads. */
function useClerkEnvironment(): ClerkEnvironmentLike {
  return (useClerk() as unknown as { __internal_environment?: ClerkEnvironmentLike })
    .__internal_environment;
}

export function useGoogleEnabled(): boolean {
  return showGoogleButton(useClerkEnvironment());
}

export function useEmailCodeEnabled(): boolean {
  return showEmailCode(useClerkEnvironment());
}

export function usePasswordMinLength(): number | undefined {
  return passwordMinLength(useClerkEnvironment());
}

/** Whether Clerk keeps names. When it doesn't, it refuses a sign-up that
 *  sends one. */
export function useNamesEnabled(): boolean {
  return useClerkEnvironment()?.userSettings?.attributes?.first_name?.enabled === true;
}
