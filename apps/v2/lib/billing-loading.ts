import { settingsPath } from "./settings-sections";

export const BILLING_LOADING = "Loading your billing balance…";
export const CREDITS_LOADING = "Loading your credit balance…";

export function billingLoadingMessage(pathname: string | null) {
  if (pathname === settingsPath("billing")) return BILLING_LOADING;
  if (pathname === settingsPath("extra-usage")) return CREDITS_LOADING;
}
