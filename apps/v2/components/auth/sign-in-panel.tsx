"use client";

import { useId, useState } from "react";
import { useSignIn } from "@clerk/nextjs";
import { IconMailFilled } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import {
  BackButton,
  CaptchaSlot,
  describeError,
  Divider,
  ErrorNote,
  GoogleButton,
  StepTitle,
  stepMotion,
  SubmitButton,
  SubtleAction,
  SwitchHint,
} from "./bits";
import { useGoogleEnabled, usePasswordMinLength } from "./auth-strategies";
import { CodeField, IconField, PasswordField } from "./fields";
import { rememberReturnTo } from "./return-to";
import { codeSubtitle, nextStep, resendCode, verifyCode, type CodeFactor } from "./second-factor";

type Step = "start" | "verify-2fa" | "forgot-email" | "forgot-reset";

export function SignInPanel({
  onSwitch,
  onDone,
}: {
  onSwitch: () => void;
  onDone: () => void;
}) {
  const { signIn } = useSignIn();
  /* Google only when the Clerk instance has it on (production has it off). */
  const google = useGoogleEnabled();
  const minLength = usePasswordMinLength();
  const [step, setStep] = useState<Step>("start");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [factor, setFactor] = useState<CodeFactor>("totp");
  /* Device Trust: a new device confirms a delivered code before the
     session finishes (`needs_client_trust`). Same verify screen. */
  const [trust, setTrust] = useState(false);
  const [resent, setResent] = useState(false);
  const [code, setCode] = useState("");
  const [resetCode, setResetCode] = useState("");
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
    if (error) {
      setError(describeError(error));
      setBusy(false);
      return;
    }

    await continueAfter("Couldn't finish signing in. Try again.");
    setBusy(false);
  };

  /* After a password or a reset: finish, or move to the code screen for a
     second factor or a new device's trust code. */
  const continueAfter = async (fallback: string) => {
    const next = await nextStep(signIn);
    if (next.kind === "complete") {
      await finalize();
    } else if (next.kind === "code") {
      setFactor(next.factor);
      setTrust(next.trust);
      setCode("");
      setResent(false);
      setStep("verify-2fa");
      if (next.error) setError(describeError(next.error as Parameters<typeof describeError>[0]));
    } else {
      setError(fallback);
    }
  };

  const handleResend = async () => {
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);
    const { error } = await resendCode(signIn, factor);
    if (error) setError(describeError(error as Parameters<typeof describeError>[0]));
    else setResent(true);
    setBusy(false);
  };

  const handleSecondFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const { error } = await verifyCode(signIn, factor, code);

    if (error) {
      setError(describeError(error as Parameters<typeof describeError>[0]));
    } else if (signIn.status === "complete") {
      await finalize();
    } else {
      setError("Couldn't verify the code. Try again.");
    }
    setBusy(false);
  };

  const handleForgotEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const created = await signIn.create({ identifier: email });
    const { error } = created.error
      ? created
      : await signIn.resetPasswordEmailCode.sendCode();
    if (error) {
      setError(describeError(error));
    } else {
      setStep("forgot-reset");
    }
    setBusy(false);
  };

  const handleForgotReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signIn || busy) return;
    setError(null);
    setBusy(true);

    const verified = await signIn.resetPasswordEmailCode.verifyCode({
      code: resetCode,
    });
    const { error } = verified.error
      ? verified
      : await signIn.resetPasswordEmailCode.submitPassword({
          password: newPassword,
        });

    if (error) {
      setError(describeError(error));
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
    if (error) {
      setError(describeError(error));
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
              icon={IconMailFilled}
              type="email"
              autoComplete="email"
              label="Email"
              value={email}
              onChange={setEmail}
              required
              autoFocus
            />
            <PasswordField
              autoComplete="current-password"
              label="Password"
              value={password}
              onChange={setPassword}
              required
            />
            <SubtleAction
              onClick={() => goTo("forgot-email")}
              className="-mt-0.5 self-end"
            >
              Forgot password?
            </SubtleAction>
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
              describedBy={hintId}
              value={code}
              onChange={setCode}
              placeholder={factor === "backup_code" ? undefined : "123456"}
              autoFocus
              required
            />
            {(factor === "email_code" || factor === "phone_code") && (
              <SubtleAction onClick={handleResend} className="-mt-0.5 self-start">
                {resent ? "Sent. Send another code" : "Send a new code"}
              </SubtleAction>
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
            subtitle="Enter the email tied to your account and we'll send a code."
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
            subtitle={`Enter the code we sent to ${email} and pick a new password.`}
            subtitleId={hintId}
          />
          <form onSubmit={handleForgotReset} className="flex flex-col gap-2.5">
            <CodeField
              label="Code"
              describedBy={hintId}
              value={resetCode}
              onChange={setResetCode}
              placeholder="123456"
              autoFocus
              required
            />
            <PasswordField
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
