"use client";

import { useClerk } from "@clerk/nextjs";

/* Which sign-in options the Clerk instance actually has on. Production has
   Google off (password and email codes only), so the Google button must
   follow the instance's settings instead of assuming. Read from Clerk's
   loaded environment (userSettings); until it loads we don't know, and an
   unknown option stays hidden rather than offering a button that fails. */

type ProviderSettings = { enabled?: boolean; authenticatable?: boolean };
export type ClerkEnvironmentLike =
  | {
      userSettings?: {
        authenticatableSocialStrategies?: readonly string[];
        social?: Record<string, ProviderSettings | undefined>;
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

/** Re-reads on every render; the panels re-render as Clerk loads. */
export function useGoogleEnabled(): boolean {
  const clerk = useClerk() as unknown as { __internal_environment?: ClerkEnvironmentLike };
  return showGoogleButton(clerk.__internal_environment);
}
