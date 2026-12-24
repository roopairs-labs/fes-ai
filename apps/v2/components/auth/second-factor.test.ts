// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { codeSubtitle, nextStep, resendCode, verifyCode, type CodeSignIn } from "./second-factor";

/* A mocked Clerk sign-in: no live Clerk. A good code flips the status to
   complete, the way Clerk does. */
function mock({
  status,
  factors = [],
  sendError = null,
  verifyError = null,
}: {
  status: string;
  factors?: string[];
  sendError?: { message: string } | null;
  verifyError?: { message: string } | null;
}) {
  const calls: string[] = [];
  const state = { status };
  const verify = (name: string) => async ({ code }: { code: string }) => {
    calls.push(`${name}:${code}`);
    if (!verifyError) state.status = "complete";
    return { error: verifyError };
  };
  const signIn: CodeSignIn & { calls: string[] } = {
    get status() {
      return state.status;
    },
    supportedSecondFactors: factors.map((strategy) => ({ strategy })),
    calls,
    mfa: {
      sendPhoneCode: async () => {
        calls.push("sendPhoneCode");
        return { error: sendError };
      },
      sendEmailCode: async () => {
        calls.push("sendEmailCode");
        return { error: sendError };
      },
      verifyTOTP: verify("verifyTOTP"),
      verifyPhoneCode: verify("verifyPhoneCode"),
      verifyEmailCode: verify("verifyEmailCode"),
      verifyBackupCode: verify("verifyBackupCode"),
    },
  };
  return signIn;
}

describe("sign-in statuses", () => {
  test("complete finishes with no code and no sends", async () => {
    const signIn = mock({ status: "complete" });
    expect(await nextStep(signIn)).toEqual({ kind: "complete" });
    expect(signIn.calls).toEqual([]);
  });

  test("needs_second_factor prefers the authenticator, then a phone code (sent)", async () => {
    expect(await nextStep(mock({ status: "needs_second_factor", factors: ["phone_code", "totp"] }))).toMatchObject({
      kind: "code",
      factor: "totp",
      trust: false,
    });
    const phone = mock({ status: "needs_second_factor", factors: ["phone_code", "backup_code"] });
    expect(await nextStep(phone)).toMatchObject({ factor: "phone_code", trust: false, error: null });
    expect(phone.calls).toEqual(["sendPhoneCode"]);
    expect(await nextStep(mock({ status: "needs_second_factor", factors: ["backup_code"] }))).toMatchObject({
      factor: "backup_code",
    });
  });

  test("needs_client_trust emails a code, and the code completes the sign-in", async () => {
    const signIn = mock({ status: "needs_client_trust", factors: ["email_code", "phone_code"] });
    const step = await nextStep(signIn);
    expect(step).toEqual({ kind: "code", factor: "email_code", trust: true, error: null });
    expect(signIn.calls).toEqual(["sendEmailCode"]);
    expect(await verifyCode(signIn, "email_code", "123456")).toEqual({ error: null });
    expect(signIn.status).toBe("complete");
    expect(signIn.calls).toEqual(["sendEmailCode", "verifyEmailCode:123456"]);
  });

  test("needs_client_trust falls back to a phone code, and never to an authenticator", async () => {
    const phone = mock({ status: "needs_client_trust", factors: ["totp", "phone_code"] });
    expect(await nextStep(phone)).toMatchObject({ factor: "phone_code", trust: true });
    expect(await nextStep(mock({ status: "needs_client_trust", factors: ["totp"] }))).toEqual({ kind: "unsupported" });
  });

  test("a failed send is reported, a wrong code leaves the sign-in waiting", async () => {
    const failing = mock({ status: "needs_client_trust", factors: ["email_code"], sendError: { message: "Too many" } });
    expect(await nextStep(failing)).toMatchObject({ factor: "email_code", error: { message: "Too many" } });
    const wrong = mock({ status: "needs_client_trust", factors: ["email_code"], verifyError: { message: "Incorrect code" } });
    expect(await verifyCode(wrong, "email_code", "000000")).toEqual({ error: { message: "Incorrect code" } });
    expect(wrong.status).toBe("needs_client_trust");
  });

  test("resend sends a fresh email or phone code; authenticator and backup codes send nothing", async () => {
    const signIn = mock({ status: "needs_client_trust", factors: ["email_code"] });
    await nextStep(signIn);
    expect(await resendCode(signIn, "email_code")).toEqual({ error: null });
    await resendCode(signIn, "phone_code");
    await resendCode(signIn, "totp");
    await resendCode(signIn, "backup_code");
    expect(signIn.calls).toEqual(["sendEmailCode", "sendEmailCode", "sendPhoneCode"]);
  });

  test("other statuses are unsupported, and the copy names the new device", async () => {
    expect(await nextStep(mock({ status: "needs_new_password" }))).toEqual({ kind: "unsupported" });
    expect(codeSubtitle("email_code", true, "jo@acme.com")).toContain("New device");
    expect(codeSubtitle("email_code", true, "jo@acme.com")).toContain("jo@acme.com");
    expect(codeSubtitle("email_code", false, "")).not.toContain("New device");
    expect(codeSubtitle("totp", false, "")).not.toContain("\u2014");
  });
});
