"use client";

import { useId, useState } from "react";
import { useSignIn, useSignUp } from "@clerk/nextjs";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import { useQuery } from "convex/react";
import { IconMailFilled, IconUserFilled } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import type { AccountForm, InvitedAccount } from "@/lib/invited-account";
import { ANALYTICS_EVENTS, captureEvent } from "@/lib/posthog";
import { teamApi } from "@/lib/team-api";
import { signUpSubtitle } from "@/lib/team-access";
import {
  BackButton,
  CaptchaSlot,
  describeError,
  Divider,
  ErrorNote,
  failureOf,
  GoogleButton,
  isEmailTaken,
  isSignedInAlready,
  ResendCode,
  StepTitle,
  stepMotion,
  SubmitButton,
  SwitchHint,
} from "./bits";
import { useGoogleEnabled, useNamesEnabled, usePasswordMinLength } from "./auth-strategies";
import { CodeField, IconField, PasswordField } from "./fields";
import { nameParts } from "./full-name";
import { SignUpPlanLine } from "./sign-up-plan-line";
import { rememberReturnTo } from "./return-to";
import { EMAIL_TAKEN, signUpInvited } from "./sign-up-invited";

type Step = "start" | "verify-email";

/* Funnel step 2 (W-155). The email path finishes right here, so we can say so
   the moment it does. Google leaves for an SSO round trip and comes back to a
   fresh page with no panel left to report it — that half is covered by the
   Clerk user.created webhook (packages/backend/convex/clerk.ts), which PostHog
   folds together with this by distinct id. `signup_started` is captured for
   both, so the drop-off between choosing a method and having an account is
   readable on its own. */

export function SignUpPanel({
  invitedEmail,
  makeAccount,
  onSwitch,
  onCreated,
  onDone,
  aiPlans,
}: {
  /** From a team invite: the one address it works for, so it's filled in and
   *  locked. The page around the form says what it is for. */
  invitedEmail?: string;
  /** From an invite we emailed: our server makes the account, which saves them
   *  the 6-digit code. */
  makeAccount?: (form: AccountForm) => Promise<InvitedAccount>;
  onSwitch: () => void;
  /** The new account's id, right before it is signed in. */
  onCreated?: (userId: string) => void;
  onDone: () => void;
  /** The plans to mention, from a page that asks for them as it is built. */
  aiPlans?: Promise<AiPlanProvider[]>;
}) {
  const { signUp } = useSignUp();
  const { signIn } = useSignIn();
  /* Google only when the Clerk instance has it on (production has it off). */
  const google = useGoogleEnabled();
  const asksName = useNamesEnabled();
  const minLength = usePasswordMinLength();
  /* `me` answers signed-out callers too; the shell's subscription to it is
     shared, so this costs nothing extra there. */
  const mode = useQuery(teamApi.me, invitedEmail ? "skip" : {})?.mode;
  const [step, setStep] = useState<Step>("start");

  const [email, setEmail] = useState(invitedEmail ?? "");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const [busy, setBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  const finalize = async () => {
    if (signUp.createdUserId) onCreated?.(signUp.createdUserId);
    const { error } = await signUp.finalize();
    if (error) {
      setError(describeError(error));
      return;
    }
    complete();
  };

  const complete = () => {
    captureEvent(ANALYTICS_EVENTS.signupCompleted, { method: "email" });
    onDone();
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signUp || busy) return;
    setError(null);
    setBusy(true);
    captureEvent(ANALYTICS_EVENTS.signupStarted, { method: "email" });

    const form = { password, ...nameParts(name) };
    const result = makeAccount
      ? await signUpInvited(signIn, { email, form, makeAccount, onCreated })
      : "needs_code";
    if (result === "signed_in_elsewhere") {
      window.location.reload();
      return;
    }
    if (result !== "needs_code") {
      if (result === "signed_in") complete();
      else setError(result.problem);
      setBusy(false);
      return;
    }

    /* Not signUp.password: that updates an attempt left at the code step, and
       keeps whatever this one doesn't mention, like the last name. */
    const created = await signUp.create({ emailAddress: email, ...form });
    if (isSignedInAlready(created.error)) {
      window.location.reload();
      return;
    }
    /* "Try another email" is no help when the email is locked. */
    const refused =
      invitedEmail && isEmailTaken(created.error) ? EMAIL_TAKEN : failureOf(created.error);
    if (refused) {
      setError(refused);
      setBusy(false);
      return;
    }

    if (signUp.status === "complete") {
      await finalize();
    } else {
      const { error } = await signUp.verifications.sendEmailCode();
      const unsent = failureOf(error);
      if (unsent) {
        setError(unsent);
      } else {
        setStep("verify-email");
      }
    }
    setBusy(false);
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signUp || busy) return;
    setError(null);
    setBusy(true);

    /* The code works once. If only signing in failed after it, a second try
       starts from there. */
    const { error } =
      signUp.status === "complete" ? { error: null } : await signUp.verifications.verifyEmailCode({ code });
    if (isSignedInAlready(error)) return window.location.reload();
    const unverified = failureOf(error);
    if (unverified) {
      setError(unverified);
    } else if (signUp.status === "complete") {
      await finalize();
    } else {
      setError("Couldn't verify your email. Try again.");
    }
    setBusy(false);
  };

  const handleResend = async () => {
    if (!signUp || busy) return false;
    setError(null);
    const { error } = await signUp.verifications.sendEmailCode();
    const failure = failureOf(error);
    setError(failure);
    return !failure;
  };

  const handleGoogle = async () => {
    if (!signUp || busy) return;
    setError(null);
    setBusy(true);
    setRedirecting(true);
    captureEvent(ANALYTICS_EVENTS.signupStarted, { method: "google" });
    /* Both legs land on the callback, which sends the person back to the
       remembered page. No path, token or hash goes to Clerk or Google. */
    rememberReturnTo(window.location);
    const { error } = await signUp.sso({
      strategy: "oauth_google",
      redirectUrl: "/sso-callback",
      redirectCallbackUrl: "/sso-callback",
    });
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
          {!invitedEmail && (
            <StepTitle title="Create your account" subtitle={signUpSubtitle(mode)} />
          )}
          {google && (
            <>
              <GoogleButton
                onClick={handleGoogle}
                disabled={busy}
                redirecting={redirecting}
                signUp
              />
              <Divider />
            </>
          )}
          <form onSubmit={handleSignUp} className="flex flex-col gap-2.5">
            <IconField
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
            {asksName && (
              <IconField
                icon={IconUserFilled}
                type="text"
                autoComplete="name"
                label="Name"
                value={name}
                /* So a name of only spaces counts as empty. */
                onChange={(value) => setName(value.trimStart())}
                required
                autoFocus={!!invitedEmail}
              />
            )}
            <PasswordField
              autoComplete="new-password"
              label="Password"
              minLength={minLength}
              value={password}
              onChange={setPassword}
              required
            />
            <ErrorNote message={error} />
            <CaptchaSlot />
            <SubmitButton busy={busy && !redirecting} held={redirecting}>
              Create account
            </SubmitButton>
          </form>
          <SwitchHint
            prompt="Already have an account?"
            actionLabel="Sign in"
            onClick={onSwitch}
          />
          <SignUpPlanLine known={aiPlans} />
        </motion.div>
      )}

      {step === "verify-email" && (
        <motion.div key="verify-email" {...stepMotion}>
          <BackButton
            onClick={() => {
              setError(null);
              setStep("start");
            }}
          />
          <StepTitle
            title="Verify your email"
            subtitle={`Enter the 6-digit code we sent to ${signUp.emailAddress ?? email}.`}
            subtitleId={hintId}
          />
          <form onSubmit={handleVerify} className="flex flex-col gap-2.5">
            <CodeField
              label="Code"
              describedBy={hintId}
              value={code}
              onChange={setCode}
              autoFocus
              required
            />
            <ResendCode onSend={handleResend} />
            <ErrorNote message={error} />
            <SubmitButton busy={busy}>Verify email</SubmitButton>
          </form>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
