"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { IconCircleCheckFilled, IconLoader2 } from "@tabler/icons-react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { teamErrorText, type AccessMe, type GateState } from "@/lib/team-access";

/* The private beta's front door. Signed-out visitors get a landing page
   (never the chat): what FES AI is, "Private beta", and two ways in. A
   signed-in person who isn't on a team gets the request form, then a
   pending note. All presentational: the shell (access-gate-connected.tsx)
   owns the Convex calls and the Clerk modal. */

function GateFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-5 py-10">
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}

export function GateLoading() {
  return (
    <GateFrame>
      <div className="flex justify-center" aria-label="Loading">
        <IconLoader2 size={20} className="animate-spin text-muted-foreground" />
      </div>
    </GateFrame>
  );
}

export function GateError({ onRetry }: { onRetry?: () => void }) {
  return (
    <GateFrame>
      <div className="flex flex-col items-center text-center" role="alert">
        <FesLogo size={32} />
        <h1 className="mt-4 text-lg font-semibold tracking-tight">Couldn&apos;t check your access</h1>
        <p className="mt-1 text-sm text-muted-foreground">Check your connection and try again.</p>
        {onRetry && (
          <Button onClick={onRetry} className="mt-5 h-10 w-full">
            Retry
          </Button>
        )}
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
        <p className="mt-2 text-sm text-muted-foreground">
          Your AI facility manager for restaurant equipment: troubleshoot problems and find Service Companies near you.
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

export const PENDING_COPY = "Thanks. Check back here for a decision on your beta request.";

export function RequestAccessPending({ onSignOut }: { onSignOut?: () => void }) {
  return (
    <div className="flex flex-col items-center text-center">
      <IconCircleCheckFilled size={32} className="text-foreground" />
      <h1 className="mt-3 text-xl font-semibold tracking-tight">Request received</h1>
      <p className="mt-2 text-sm text-muted-foreground">{PENDING_COPY}</p>
      {onSignOut && (
        <Button variant="ghost" size="sm" onClick={onSignOut} className="mt-5">
          Sign out
        </Button>
      )}
    </div>
  );
}

export function RequestAccessForm({
  onSubmit,
  defaultName = "",
  email,
}: {
  onSubmit: (args: ReturnType<typeof accessRequestArgs>) => Promise<void>;
  defaultName?: string;
  email?: string;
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
        <h1 className="text-xl font-semibold tracking-tight">Request access</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          FES AI is in private beta.{email ? ` You're signed in as ${email}.` : ""} Tell us a little about your team.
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
      <Button type="submit" disabled={busy} className="h-10">
        {busy ? "Sending" : "Request access"}
      </Button>
    </form>
  );
}

/** The request-access face: the form, or the pending note once sent. */
export function RequestAccessScreen({
  me,
  onSubmit,
  onSignOut,
  defaultName,
}: {
  me: AccessMe;
  onSubmit: (args: ReturnType<typeof accessRequestArgs>) => Promise<void>;
  onSignOut?: () => void;
  defaultName?: string;
}) {
  return (
    <GateFrame>
      {me.pendingRequest?.status === "denied" ? (
        <div className="text-center">
          <h1 className="text-xl font-semibold">Request not approved</h1>
          <p className="mt-2 text-sm text-muted-foreground">If your company already has access, ask its admin for an invite.</p>
          {onSignOut && <Button variant="ghost" className="mt-4" onClick={onSignOut}>Sign out</Button>}
        </div>
      ) : me.pendingRequest?.status === "pending" ? (
        <RequestAccessPending {...(onSignOut ? { onSignOut } : {})} />
      ) : (
        <RequestAccessForm onSubmit={onSubmit} {...(defaultName ? { defaultName } : {})} />
      )}
    </GateFrame>
  );
}

/** Picks the face for a gate state. `open` renders the app as it is. */
export function AccessGateView({
  state,
  children,
  landing,
  requestAccess,
  onRetry,
}: {
  state: GateState;
  children: ReactNode;
  landing: ReactNode;
  requestAccess: ReactNode;
  onRetry?: () => void;
}) {
  if (state === "loading") return <GateLoading />;
  if (state === "error") return <GateError {...(onRetry ? { onRetry } : {})} />;
  if (state === "sign_in") return <>{landing}</>;
  if (state === "request_access") return <>{requestAccess}</>;
  return <>{children}</>;
}
