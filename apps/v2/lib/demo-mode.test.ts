// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  assertNoDemoUserInProduction,
  demoModeProblem,
  demoUserId,
  isProductionDeployment,
  skipsDemoSignIn,
} from "./demo-mode";

const PROD = { NODE_ENV: "production", VERCEL_ENV: "production" };

describe("demo user guard", () => {
  test("refuses to start a production deployment with FES_DEMO_USER_ID set", () => {
    const env = { ...PROD, FES_DEMO_USER_ID: "user_demo" };
    expect(demoModeProblem(env)).toContain("FES_DEMO_USER_ID");
    expect(() => assertNoDemoUserInProduction(env)).toThrow(/FES_DEMO_USER_ID/);
    expect(demoUserId(env)).toBeNull();
  });

  test("production without the demo user starts normally", () => {
    expect(() => assertNoDemoUserInProduction(PROD)).not.toThrow();
    expect(() =>
      assertNoDemoUserInProduction({ ...PROD, FES_DEMO_USER_ID: "  " }),
    ).not.toThrow();
    expect(demoUserId(PROD)).toBeNull();
  });

  test("a local production build (no VERCEL_ENV) keeps test mode", () => {
    const env = { NODE_ENV: "production", FES_DEMO_USER_ID: "user_demo" };
    expect(isProductionDeployment(env)).toBe(false);
    expect(() => assertNoDemoUserInProduction(env)).not.toThrow();
    expect(demoUserId(env)).toBe("user_demo");
  });

  test("a Vercel preview keeps test mode", () => {
    const env = {
      NODE_ENV: "production",
      VERCEL_ENV: "preview",
      FES_DEMO_USER_ID: " user_demo ",
    };
    expect(() => assertNoDemoUserInProduction(env)).not.toThrow();
    expect(demoUserId(env)).toBe("user_demo");
  });

  test("dev with no demo user is off", () => {
    expect(demoUserId({ NODE_ENV: "development" })).toBeNull();
  });
});

describe("signed-out paths in test mode", () => {
  test("/connect and its subpaths stay public", () => {
    expect(skipsDemoSignIn("/connect")).toBe(true);
    expect(skipsDemoSignIn("/connect/")).toBe(true);
  });

  test("the sign-in flow and shared links stay public", () => {
    for (const path of ["/try", "/sso-callback", "/api/chat", "/share/abc", "/doc/x", "/mermaid-frame"]) {
      expect(skipsDemoSignIn(path)).toBe(true);
    }
  });

  test("the app itself and look-alike paths still go through /try", () => {
    for (const path of ["/", "/history", "/connectors/verify", "/connection"]) {
      expect(skipsDemoSignIn(path)).toBe(false);
    }
  });
});

describe("team beta paths", () => {
  test("invite links and request access never sign in as the shared test user", () => {
    expect(skipsDemoSignIn("/invite/abc123")).toBe(true);
    expect(skipsDemoSignIn("/request-access")).toBe(true);
    expect(skipsDemoSignIn("/team")).toBe(false);
    expect(skipsDemoSignIn("/requests")).toBe(false);
  });
});
