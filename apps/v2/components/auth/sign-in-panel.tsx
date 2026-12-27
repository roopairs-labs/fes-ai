"use client";

import { useId, useRef, useState } from "react";
import { useSignIn } from "@clerk/nextjs";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { IconMailFilled } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import {
  BackButton,
  CaptchaSlot,
  describeError,
  Divider,
  ErrorNote,
  failureOf,
  GoogleButton,
  isSignedInAlready,
  ResendCode,
  StepTitle,
  stepMotion,
  SubmitButton,
  SubtleAction,
  SwitchHint,
} from "./bits";
import { useEmailCodeEnabled, useGoogleEnabled, usePasswordMinLength } from "./auth-strategies";
import { CodeField, IconField, PasswordField } from "./fields";
import { rememberReturnTo } from "./return-to";
import { codeSubtitle, nextStep, resendCode, verifyCode, type CodeFactor } from "./second-factor";

type Step = "start" | "email-code" | "verify-2fa" | "forgot-email" | "forgot-reset";

export function SignInPanel({
  invitedEmail,
  onSwitch,
  onDone,
}: {
  /** From a team invite: the one address it works for, so it's filled in and
   *  locked, as on the sign-up form. */
  invitedEmail?: string;
  onSwitch: () => void;
  onDone: () => void;
}) {
  const { signIn } = useSignIn();
  /* Google only when the Clerk instance has it on (production has it off). */
  const google = useGoogleEnabled();
  const emailCode = useEmailCodeEnabled();
  const minLength = usePasswordMinLength();
  const [step, setStep] = useState<Step>("start");

  const emailField = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [password, setPassword] = useState("");
  const [factor, setFactor] = useState<CodeFactor>("totp");
  /* Device Trust: a new device confirms a delivered code before the
     session finishes (`needs_client_trust`). Same verify screen. */
  const [trust, setTrust] = useState(false);
  const [code, setCode] = useState("");
  /* The password was right, but Clerk found it in a known leak and won't take
     it until it's changed. */
  const [leaked, setLeaked] = useState(false);
  const [resetCode, setResetCode] = useState("");
  const [codeAccepted, setCodeAccepted] = useState(false);
  const [newPassword, setNewPassword] = useState("");

  const [busy, setBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  const goTo = (next: Step) => {
    setError(null);
    setStep(next);
  };

  /* A completed sign-in becomes the active session; the modal's owner
     unmounts us once Clerk reports a user, so just report success. */
  const finalize = async () => {
    const { error } = await signIn.finalize();
    if (error) {
      setError(describeError(error));
      return;
    }
    onDone();
  };

  const handlePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const { error } = await signIn.password({ identifier: email, password });
    if (isSignedInAlready(error)) return window.location.reload();
    const failure = failureOf(error);
    if (failure) {
      if (error && isClerkAPIResponseError(error) && error.errors[0]?.code === "form_password_pwned") {
        setLeaked(true);
        setStep("forgot-email");
      } else {
        setError(failure);
      }
      setBusy(false);
      return;
    }

    await continueAfter("Couldn't finish signing in. Try again.");
    setBusy(false);
  };

  const handleEmailCode = async () => {
    if (!emailField.current?.reportValidity()) return;
    if (!(await sendCode(() => signIn.emailCode.sendCode({ emailAddress: email })))) return;
    setCode("");
    setStep("email-code");
  };

  const handleVerifyEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const { error } = await signIn.emailCode.verifyCode({ code });
    const failure = failureOf(error);
    if (failure) setError(failure);
    else await continueAfter("Couldn't finish signing in. Try again.");
    setBusy(false);
  };

  /* After a password, an emailed code or a reset: finish, or move to the code
     screen for a second factor or a new device's trust code. */
  const continueAfter = async (fallback: string) => {
    const next = await nextStep(signIn);
    if (next.kind === "complete") {
      await finalize();
    } else if (next.kind === "code") {
      setFactor(next.factor);
      setTrust(next.trust);
      setCode("");
      setStep("verify-2fa");
      setError(failureOf(next.error as Parameters<typeof describeError>[0]));
    } else {
      setError(fallback);
    }
  };

  /* Whether the code went out. With no sign-in to send one for, Clerk throws
     instead of handing back an error. */
  const sendCode = async (send: () => Promise<{ error: unknown }>) => {
    if (!signIn || busy) return false;
    setError(null);
    setBusy(true);
    const { error } = await send().catch((error: unknown) => ({ error }));
    if (isSignedInAlready(error as Error | null)) {
      window.location.reload();
      return false;
    }
    const failure = failureOf(
      error as Parameters<typeof describeError>[0],
      "Couldn't send a code. Try again.",
    );
    setError(failure);
    setBusy(false);
    return !failure;
  };

  const handleSecondFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const { error } = await verifyCode(signIn, factor, code);
    const failure = failureOf(error as Parameters<typeof describeError>[0]);
    if (failure) {
      setError(failure);
    } else if (signIn.status === "complete") {
      await finalize();
    } else {
      setError("Couldn't verify the code. Try again.");
    }
    setBusy(false);
  };

  const handleForgotEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const sent = await sendCode(async () => {
      const created = await signIn.create({ identifier: email });
      return created.error ? created : await signIn.resetPasswordEmailCode.sendCode();
    });
    if (!sent) return;
    setResetCode("");
    setCodeAccepted(false);
    setStep("forgot-reset");
  };

  const handleForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    /* Clerk takes a code once. After it refuses a password, only the next
       password goes to it. */
    if (signIn.status !== "needs_new_password") {
      const { error } = await signIn.resetPasswordEmailCode.verifyCode({ code: resetCode });
      const failure = failureOf(error);
      if (failure) {
        setError(failure);
        setBusy(false);
        return;
      }
    }

    const { error } = await signIn.resetPasswordEmailCode.submitPassword({
      password: newPassword,
      signOutOfOtherSessions: true,
    });
    const failure = failureOf(error);
    if (failure) {
      setError(failure);
      setCodeAccepted(signIn.status === "needs_new_password");
    } else {
      await continueAfter("Couldn't reset the password. Try again.");
    }
    setBusy(false);
  };

  const handleGoogle = async () => {
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);
    setRedirecting(true);
    /* Both legs land on the callback, which sends the person back to the
       remembered page. No path, token or hash goes to Clerk or Google. */
    rememberReturnTo(window.location);
    const { error } = await signIn.sso({
      strategy: "oauth_google",
      redirectUrl: "/sso-callback",
      redirectCallbackUrl: "/sso-callback",
    });
    if (isSignedInAlready(error)) return window.location.reload();
    const failure = failureOf(error);
    if (failure) {
      setError(failure);
      setBusy(false);
      setRedirecting(false);
    }
  };

  return (
    <AnimatePresence mode="wait" initial={false}>
      {step === "start" && (
        <motion.div key="start" {...stepMotion}>
          <StepTitle
            title="Welcome back"
            subtitle="Sign in to your FES AI account."
          />
          {google && (
            <>
              <GoogleButton
                onClick={handleGoogle}
                disabled={busy}
                redirecting={redirecting}
              />
              <Divider />
            </>
          )}
          <form onSubmit={handlePassword} className="flex flex-col gap-2.5">
            <IconField
              ref={emailField}
              icon={IconMailFilled}
              type="email"
              autoComplete="email"
              label="Email"
              value={email}
              onChange={setEmail}
              required
              readOnly={!!invitedEmail}
              autoFocus={!invitedEmail}
            />
            <PasswordField
              autoComplete="current-password"
              label="Password"
              value={password}
              onChange={setPassword}
              required
              autoFocus={!!invitedEmail}
            />
            <div className="-mt-0.5 flex">
              {emailCode && (
                <SubtleAction onClick={handleEmailCode}>Email me a code</SubtleAction>
              )}
              <SubtleAction
                onClick={() => {
                  setLeaked(false);
                  goTo("forgot-email");
                }}
                className="ml-auto"
              >
                Forgot password?
              </SubtleAction>
            </div>
            <ErrorNote message={error} />
            <CaptchaSlot />
            <SubmitButton busy={busy && !redirecting} held={redirecting}>
              Continue
            </SubmitButton>
          </form>
          <SwitchHint
            prompt="Don't have an account?"
            actionLabel="Sign up"
            onClick={onSwitch}
          />
        </motion.div>
      )}

      {step === "email-code" && (
        <motion.div key="email-code" {...stepMotion}>
          <BackButton onClick={() => goTo("start")} />
          <StepTitle
            title="Check your email"
            subtitle={`Enter the 6-digit code we sent to ${email}.`}
            subtitleId={hintId}
          />
          <form onSubmit={handleVerifyEmailCode} className="flex flex-col gap-2.5">
            <CodeField
              label="Code"
              describedBy={hintId}
              value={code}
              onChange={setCode}
              autoFocus
              required
            />
            <ResendCode onSend={() => sendCode(() => signIn.emailCode.sendCode())} />
            <ErrorNote message={error} />
            <SubmitButton busy={busy}>Continue</SubmitButton>
          </form>
        </motion.div>
      )}

      {step === "verify-2fa" && (
        <motion.div key="verify-2fa" {...stepMotion}>
          <BackButton onClick={() => goTo("start")} />
          <StepTitle
            title={trust ? "Confirm it's you" : "Two-factor authentication"}
            subtitle={codeSubtitle(factor, trust, email)}
            subtitleId={hintId}
          />
          <form onSubmit={handleSecondFactor} className="flex flex-col gap-2.5">
            <CodeField
              /* A new field per kind of code, so choosing a backup code
                 moves focus into it instead of losing it with the link. */
              key={factor}
              label={factor === "backup_code" ? "Backup code" : "Code"}
              backup={factor === "backup_code"}
              describedBy={hintId}
              value={code}
              onChange={setCode}
              autoFocus
              required
            />
            {(factor === "email_code" || factor === "phone_code") && (
              <ResendCode onSend={() => sendCode(() => resendCode(signIn, factor))} />
            )}
            {!trust && factor !== "backup_code" && (
              <SubtleAction
                onClick={() => {
                  setFactor("backup_code");
                  setCode("");
                }}
                className="-mt-0.5 self-start"
              >
                Use a backup code instead
              </SubtleAction>
            )}
            <ErrorNote message={error} />
            <SubmitButton busy={busy}>Verify</SubmitButton>
          </form>
        </motion.div>
      )}

      {step === "forgot-email" && (
        <motion.div key="forgot-email" {...stepMotion}>
          <BackButton onClick={() => goTo("start")} />
          <StepTitle
            title="Reset your password"
            subtitle={
              leaked
                ? "Your password was found in an online data breach, so it can't be used anymore. We'll email you a code to set a new one."
                : invitedEmail
                  ? "We'll email you a code to set a new one."
                  : "Enter the email tied to your account and we'll send a code."
            }
            subtitleId={hintId}
          />
          <form onSubmit={handleForgotEmail} className="flex flex-col gap-2.5">
            <IconField
              icon={IconMailFilled}
              type="email"
              autoComplete="email"
              label="Email"
              describedBy={hintId}
              value={email}
              onChange={setEmail}
              required
              readOnly={!!invitedEmail}
              autoFocus
            />
            <ErrorNote message={error} />
            <SubmitButton busy={busy}>Send code</SubmitButton>
          </form>
        </motion.div>
      )}

      {step === "forgot-reset" && (
        <motion.div key="forgot-reset" {...stepMotion}>
          <BackButton onClick={() => goTo("forgot-email")} />
          <StepTitle
            title="Set a new password"
            subtitle={
              codeAccepted
                ? "Your code worked. Pick a new password."
                : `Enter the code we sent to ${email} and pick a new password.`
            }
            subtitleId={hintId}
          />
          <form onSubmit={handleForgotReset} className="flex flex-col gap-2.5">
            {!codeAccepted && (
              <>
                <CodeField
                  label="Code"
                  describedBy={hintId}
                  value={resetCode}
                  onChange={setResetCode}
                  autoFocus
                  required
                />
                <ResendCode
                  onSend={() => sendCode(() => signIn.resetPasswordEmailCode.sendCode())}
                />
              </>
            )}
            <PasswordField
              /* A new field once the code field is gone, so focus moves here
                 instead of going with it. */
              key={codeAccepted ? "retry" : "first"}
              autoFocus={codeAccepted}
              autoComplete="new-password"
              label="New password"
              minLength={minLength}
              value={newPassword}
              onChange={setNewPassword}
              required
            />
            <ErrorNote message={error} />
            <SubmitButton busy={busy}>Reset password</SubmitButton>
          </form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
