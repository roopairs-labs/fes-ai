"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { IconCircleCheckFilled, IconLoader2 } from "@tabler/icons-react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { teamErrorText, type AccessMe, type GateState } from "@/lib/team-access";
import { cn } from "@/lib/utils";
import { InviteEnded } from "./invite-ended";
import { OfflineNote } from "./offline-note";

/* The private beta's front door. Signed-out visitors get a landing page
   (never the chat): what FES AI is, "Private beta", and two ways in. A
   signed-in person who isn't on a team gets the invites waiting for them
   (invite-offer.tsx), word that they're no longer on theirs (seat-ended.tsx),
   or the request form, then a pending note. All presentational: the shell
   (access-gate-connected.tsx) owns the Convex calls and the Clerk modal. */

export function GateFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-5 py-10">
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}

export function GateLoading({ message }: { message?: string } = {}) {
  return (
    <GateFrame>
      <div className="flex items-center justify-center gap-2" role={message ? "status" : undefined} aria-label={message ? undefined : "Loading"}>
        <IconLoader2 size={20} className="animate-spin text-muted-foreground" />
        {message && <span className="text-sm text-muted-foreground">{message}</span>}
      </div>
    </GateFrame>
  );
}

export function GateError({
  title = "Couldn't check your access",
  detail = "Check your connection and try again.",
  onRetry,
  children,
}: {
  title?: string;
  detail?: string;
  onRetry?: () => void;
  /** A quieter way on, below Retry. */
  children?: ReactNode;
}) {
  return (
    <GateFrame>
      <div className="flex flex-col items-center text-center" role="alert">
        <FesLogo size={32} />
        <h1 className="mt-4 text-lg font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-balance text-muted-foreground">{detail}</p>
        {onRetry && (
          <Button onClick={onRetry} className="mt-5 h-10 w-full">
            Retry
          </Button>
        )}
        {children}
      </div>
    </GateFrame>
  );
}

export function BetaLanding({
  onRequestAccess,
  onSignIn,
}: {
  onRequestAccess: () => void;
  onSignIn: () => void;
}) {
  return (
    <GateFrame>
      <div className="flex flex-col items-center text-center">
        <FesLogo size={40} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">FES AI</h1>
        <p className="mt-2 text-sm text-balance text-muted-foreground">
          Your AI for restaurant equipment: troubleshoot problems and find Service Companies near you.
        </p>
        <span className="mt-4 rounded-full bg-foreground/[0.07] px-2.5 py-1 text-xs font-medium">Private beta</span>
        <div className="mt-6 flex w-full flex-col gap-2">
          <Button onClick={onRequestAccess} className="h-10 w-full">
            Request beta access
          </Button>
          <Button variant="ghost" onClick={onSignIn} className="h-10 w-full">
            Sign in
          </Button>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          We verify your email first, then ask a few questions about your team.
        </p>
      </div>
    </GateFrame>
  );
}

export type AccessRequestFields = { name: string; company: string; role: string; note: string };

export const REQUEST_LIMITS = { name: 120, company: 120, role: 80, note: 1000 } as const;

/** The first problem with the form, or null when it can be sent. */
export function accessRequestProblem(fields: AccessRequestFields): string | null {
  if (!fields.name.trim()) return "Your name is required.";
  for (const key of Object.keys(REQUEST_LIMITS) as (keyof AccessRequestFields)[]) {
    if (fields[key].trim().length > REQUEST_LIMITS[key]) return `That ${key} is too long.`;
  }
  return null;
}

/** Only the fields with something in them, trimmed: the requestAccess args. */
export function accessRequestArgs(fields: AccessRequestFields): {
  name: string;
  company?: string;
  role?: string;
  note?: string;
} {
  const out: { name: string; company?: string; role?: string; note?: string } = { name: fields.name.trim() };
  if (fields.company.trim()) out.company = fields.company.trim();
  if (fields.role.trim()) out.role = fields.role.trim();
  if (fields.note.trim()) out.note = fields.note.trim();
  return out;
}

/** A screen's title. It takes the focus when the button that led here is gone. */
function Title({
  takesFocus = false,
  className,
  children,
}: {
  takesFocus?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takesFocus) ref.current?.focus();
  }, [takesFocus]);
  return (
    <h1 ref={ref} tabIndex={-1} className={cn("text-xl font-semibold tracking-tight outline-none", className)}>
      {children}
    </h1>
  );
}

export const PENDING_COPY = "Thanks. Check back here for a decision on your beta request.";
/* Only a yes is emailed, as an invite. A no shows here and nowhere else. */
export const PENDING_EMAIL_COPY =
  "Thanks. If we approve your beta request, we'll email you an invite. Either way, our answer will show here.";

export function RequestAccessPending({ takesFocus, emailOn }: { takesFocus: boolean; emailOn: boolean }) {
  return (
    <div className="flex flex-col items-center text-center">
      <IconCircleCheckFilled size={32} className="text-foreground" />
      <Title takesFocus={takesFocus} className="mt-3">
        Request received
      </Title>
      <p className="mt-2 text-sm text-balance text-muted-foreground">{emailOn ? PENDING_EMAIL_COPY : PENDING_COPY}</p>
    </div>
  );
}

function RequestRefused({ onAskAgain }: { onAskAgain: () => void }) {
  return (
    <div className="text-center">
      <h1 className="text-xl font-semibold tracking-tight">Your request wasn&apos;t approved</h1>
      <p className="mt-2 text-sm text-balance text-muted-foreground">
        If your company already uses FES AI, ask its admin for an invite. If something has changed, you can ask again.
      </p>
      <Button onClick={onAskAgain} className="mt-5 h-10 w-full">
        Ask again
      </Button>
    </div>
  );
}

export function RequestAccessForm({
  onSubmit,
  defaultName = "",
  offline = false,
  takesFocus = false,
}: {
  onSubmit: (args: ReturnType<typeof accessRequestArgs>) => Promise<void>;
  defaultName?: string;
  /** The connection is down. What's sent waits, and goes when it's back. */
  offline?: boolean;
  /** Opened by a button that is now gone, so the focus moves here. */
  takesFocus?: boolean;
}) {
  const [fields, setFields] = useState<AccessRequestFields>({ name: defaultName, company: "", role: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof AccessRequestFields) => (event: { target: { value: string } }) =>
    setFields((prev) => ({ ...prev, [key]: event.target.value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = accessRequestProblem(fields);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(accessRequestArgs(fields));
    } catch (err) {
      setError(teamErrorText(err, "Couldn't send that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label="Request access">
      <div className="mb-2 text-center">
        <Title takesFocus={takesFocus}>Request access</Title>
        <p className="mt-1 text-sm text-muted-foreground">
          FES AI is in private beta. Tell us a little about your team.
        </p>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <Input name="name" required maxLength={REQUEST_LIMITS.name} value={fields.name} onChange={set("name")} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Company
        <Input name="company" maxLength={REQUEST_LIMITS.company} value={fields.company} onChange={set("company")} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Your role
        <Input
          name="role"
          placeholder="Facility manager, owner, technician"
          maxLength={REQUEST_LIMITS.role}
          value={fields.role}
          onChange={set("role")}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Anything else?
        <textarea
          name="note"
          rows={3}
          maxLength={REQUEST_LIMITS.note}
          value={fields.note}
          onChange={set("note")}
          className="w-full rounded-lg bg-transparent px-3 py-2 text-sm ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button
          type="submit"
          disabled={busy}
          focusableWhenDisabled
          className="h-10 w-full data-disabled:pointer-events-none data-disabled:opacity-50"
        >
          {busy ? "Sending" : "Request access"}
        </Button>
        <OfflineNote shown={busy && offline}>
          You&apos;re offline. Your request will go through when you&apos;re back online.
        </OfflineNote>
      </div>
    </form>
  );
}

/** The request-access face: the form, the pending note once sent, the answer
 *  when it was no, or word that the invite they got no longer works. */
export function RequestAccessScreen({
  me,
  onSubmit,
  onAskAgain,
  emailOn = false,
  defaultName,
  offline,
}: {
  me: AccessMe;
  onSubmit: (args: ReturnType<typeof accessRequestArgs>) => Promise<void>;
  /** Asks for another invite, with what they told us before. */
  onAskAgain: () => Promise<unknown>;
  /** Whether an approval goes out by email. */
  emailOn?: boolean;
  defaultName?: string;
  offline?: boolean;
}) {
  const request = me.pendingRequest;
  /* Which refusal they're asking again about, so that the next answer shows
     even when it is another refusal. */
  const [askingAgain, setAskingAgain] = useState<number | null>(null);
  /* The form goes once its request is in, and the focus with it. */
  const [sent, setSent] = useState(false);
  if (request?.status === "denied" && request.createdAt !== askingAgain) {
    return <RequestRefused onAskAgain={() => setAskingAgain(request.createdAt)} />;
  }
  if (request?.status === "pending") return <RequestAccessPending takesFocus={sent} emailOn={emailOn} />;
  if (request?.status === "invite_ended") {
    return (
      <InviteEnded
        offline={offline}
        onAskAgain={() => {
          setSent(true);
          return onAskAgain();
        }}
      />
    );
  }
  return (
    <RequestAccessForm
      onSubmit={(args) => {
        setSent(true);
        return onSubmit(args);
      }}
      offline={offline}
      takesFocus={askingAgain !== null}
      {...(defaultName ? { defaultName } : {})}
    />
  );
}

/** Picks the face for a gate state. `open` renders the app as it is. */
export function AccessGateView({
  state,
  loadingMessage,
  children,
  landing,
  requestAccess,
  onRetry,
}: {
  state: GateState;
  loadingMessage?: string;
  children: ReactNode;
  landing: ReactNode;
  /** For someone signed in without a seat, invited or not. */
  requestAccess: ReactNode;
  onRetry?: () => void;
}) {
  if (state === "loading") return <GateLoading message={loadingMessage} />;
  if (state === "error") return <GateError {...(onRetry ? { onRetry } : {})} />;
  if (state === "sign_in") return <>{landing}</>;
  if (state === "invited" || state === "ended" || state === "request_access") return <>{requestAccess}</>;
  return <>{children}</>;
}
