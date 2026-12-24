/* What happens after the first sign-in step (password, or a password
   reset): finish, ask for a second factor, or, on a new device under
   Clerk's Device Trust, ask for the code Clerk sends before the session can
   finish (`needs_client_trust`). Both code cases share the panel's one
   verify screen. Kept free of React so the flow is tested with a mocked
   sign-in object. */

export type CodeFactor = "totp" | "phone_code" | "email_code" | "backup_code";

type Result = Promise<{ error: unknown }>;

/** The slice of Clerk's SignInFuture this flow touches. */
export type CodeSignIn = {
  readonly status: string | null;
  readonly supportedSecondFactors: ReadonlyArray<{ strategy: string }> | null;
  mfa: {
    sendPhoneCode: () => Result;
    sendEmailCode: () => Result;
    verifyTOTP: (params: { code: string }) => Result;
    verifyPhoneCode: (params: { code: string }) => Result;
    verifyEmailCode: (params: { code: string }) => Result;
    verifyBackupCode: (params: { code: string }) => Result;
  };
};

export type NextStep =
  | { kind: "complete" }
  | { kind: "code"; factor: CodeFactor; trust: boolean; error: unknown }
  | { kind: "unsupported" };

function offers(signIn: CodeSignIn, strategy: string): boolean {
  return (signIn.supportedSecondFactors ?? []).some((factor) => factor.strategy === strategy);
}

/** Sends a code for factors Clerk delivers (email, phone); others are a no-op. */
export async function sendCode(signIn: CodeSignIn, factor: CodeFactor): Promise<{ error: unknown }> {
  if (factor === "email_code") return await signIn.mfa.sendEmailCode();
  if (factor === "phone_code") return await signIn.mfa.sendPhoneCode();
  return { error: null };
}

/** The "Send a new code" link: same as the first send. */
export const resendCode = sendCode;

export async function nextStep(signIn: CodeSignIn): Promise<NextStep> {
  if (signIn.status === "complete") return { kind: "complete" };

  if (signIn.status === "needs_second_factor") {
    const factor: CodeFactor = offers(signIn, "totp")
      ? "totp"
      : offers(signIn, "phone_code")
        ? "phone_code"
        : offers(signIn, "email_code")
          ? "email_code"
          : "backup_code";
    const { error } = await sendCode(signIn, factor);
    return { kind: "code", factor, trust: false, error: error ?? null };
  }

  if (signIn.status === "needs_client_trust") {
    // A new device proves itself with a delivered code; an authenticator or
    // backup code doesn't count for Device Trust.
    const factor: CodeFactor | null = offers(signIn, "email_code")
      ? "email_code"
      : offers(signIn, "phone_code")
        ? "phone_code"
        : null;
    if (!factor) return { kind: "unsupported" };
    const { error } = await sendCode(signIn, factor);
    return { kind: "code", factor, trust: true, error: error ?? null };
  }

  return { kind: "unsupported" };
}

export async function verifyCode(signIn: CodeSignIn, factor: CodeFactor, code: string): Promise<{ error: unknown }> {
  switch (factor) {
    case "totp":
      return await signIn.mfa.verifyTOTP({ code });
    case "phone_code":
      return await signIn.mfa.verifyPhoneCode({ code });
    case "email_code":
      return await signIn.mfa.verifyEmailCode({ code });
    case "backup_code":
      return await signIn.mfa.verifyBackupCode({ code });
  }
}

export function codeSubtitle(factor: CodeFactor, trust: boolean, email: string): string {
  if (factor === "email_code") {
    return trust
      ? `New device. Enter the code we just emailed to ${email || "you"} to finish signing in.`
      : "Enter the code we just emailed you.";
  }
  if (factor === "phone_code") {
    return trust
      ? "New device. Enter the code we just sent to your phone to finish signing in."
      : "Enter the code we just sent to your phone.";
  }
  if (factor === "totp") return "Enter the 6-digit code from your authenticator app.";
  return "Enter one of your backup codes.";
}
