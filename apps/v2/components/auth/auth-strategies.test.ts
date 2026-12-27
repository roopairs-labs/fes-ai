// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  passwordMinLength,
  showEmailCode,
  showGoogleButton,
  socialStrategyEnabled,
} from "./auth-strategies";

describe("Google button follows the Clerk instance", () => {
  test("on when Clerk lists Google as an authenticatable strategy", () => {
    expect(showGoogleButton({ userSettings: { authenticatableSocialStrategies: ["oauth_google"] } })).toBe(true);
    expect(showGoogleButton({ userSettings: { social: { oauth_google: { enabled: true, authenticatable: true } } } })).toBe(true);
  });

  test("off when Google is disabled (production: password and email only)", () => {
    expect(showGoogleButton({ userSettings: { authenticatableSocialStrategies: [] } })).toBe(false);
    expect(showGoogleButton({ userSettings: { authenticatableSocialStrategies: ["oauth_github"] } })).toBe(false);
    expect(showGoogleButton({ userSettings: { social: { oauth_google: { enabled: false } } } })).toBe(false);
    expect(showGoogleButton({ userSettings: { social: { oauth_google: { enabled: true, authenticatable: false } } } })).toBe(false);
    expect(showGoogleButton({ userSettings: { social: {} } })).toBe(false);
  });

  test("hidden while Clerk hasn't loaded its environment", () => {
    expect(socialStrategyEnabled(undefined, "oauth_google")).toBeNull();
    expect(socialStrategyEnabled({}, "oauth_google")).toBeNull();
    expect(showGoogleButton(null)).toBe(false);
  });

  test("both panels gate the Google button and its divider on the setting", () => {
    for (const file of ["./sign-in-panel.tsx", "./sign-up-panel.tsx"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src).toContain("useGoogleEnabled()");
      expect(src).toMatch(/\{google && \(\s*<>\s*<GoogleButton/);
    }
  });
});

describe("signing in with an emailed code follows the Clerk instance", () => {
  const withEmail = (email_address: { used_for_first_factor: boolean; first_factors: string[] }) => ({
    userSettings: { attributes: { email_address } },
  });

  test("on when a code is enough to sign in (production)", () => {
    expect(showEmailCode(withEmail({ used_for_first_factor: true, first_factors: ["email_code"] }))).toBe(true);
  });

  test("off when Clerk wants a password or an emailed link", () => {
    expect(showEmailCode(withEmail({ used_for_first_factor: true, first_factors: [] }))).toBe(false);
    expect(showEmailCode(withEmail({ used_for_first_factor: true, first_factors: ["email_link"] }))).toBe(false);
    expect(showEmailCode(withEmail({ used_for_first_factor: false, first_factors: ["email_code"] }))).toBe(false);
  });

  test("hidden while Clerk hasn't loaded its environment", () => {
    expect(showEmailCode(undefined)).toBe(false);
    expect(showEmailCode({ userSettings: {} })).toBe(false);
  });
});

describe("password minimum follows the Clerk instance", () => {
  test("is the number Clerk enforces", () => {
    expect(passwordMinLength({ userSettings: { passwordSettings: { min_length: 15 } } })).toBe(15);
  });

  test("unknown while Clerk hasn't loaded its environment", () => {
    expect(passwordMinLength(undefined)).toBeUndefined();
    expect(passwordMinLength({})).toBeUndefined();
  });
});
