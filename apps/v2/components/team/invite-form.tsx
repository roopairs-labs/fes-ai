"use client";

import { useEffect, useState, type FormEvent } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { teamErrorText } from "@/lib/team-access";
import { INVITE_ROLES, openInviteFrom, type InviteRole } from "@/lib/team-list";
import { cn } from "@/lib/utils";
import { CopyInviteLink } from "./copy-invite-link";
import { RolePicker } from "./role-picker";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleaned = (email: string) => email.trim().toLowerCase();

type InviteId = Id<"invites">;

type Outcome =
  | { kind: "refused"; text: string }
  /** The address has an open invite. The id is there for people who may manage it. */
  | { kind: "open"; email: string; inviteId: InviteId | null }
  | { kind: "invited"; email: string; inviteId: InviteId }
  | { kind: "link"; inviteId: InviteId; url: string };

/** Whether the outcome is about an invite that was cancelled, used or ran out since. */
const isOver = (outcome: Outcome, openInvites: readonly InviteId[] | undefined) =>
  "inviteId" in outcome && outcome.inviteId !== null && openInvites?.includes(outcome.inviteId) === false;

export function InviteForm({
  emailOn,
  openInvites,
  onCreate,
  onResend,
  getLink,
}: {
  /** Whether invites are emailed. If not, the form hands over a link. */
  emailOn: boolean;
  /** The invites that still work, once that is known. */
  openInvites?: readonly InviteId[];
  onCreate: (args: { email: string; role: InviteRole }) => Promise<{ inviteId: InviteId; inviteUrl: string }>;
  onResend: (inviteId: InviteId) => Promise<unknown>;
  /** Rejects when the server refused, after the caller showed why. */
  getLink: (inviteId: InviteId) => Promise<string>;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [latest, setOutcome] = useState<Outcome | null>(null);
  const outcome = latest && isOver(latest, openInvites) ? null : latest;

  /* A message is about the address it answered, so it goes once that changes.
     A link stays: it still has to be copied. */
  const edit = (next: string) => {
    setEmail(next);
    setOutcome((said) => (said?.kind === "link" ? said : null));
  };
  /** Makes room for the next address, unless it's being typed already. */
  const finish = (sentTo: string, said: Outcome) => {
    setEmail((typed) => (cleaned(typed) === sentTo ? "" : typed));
    setOutcome(said);
  };
  const refuse = (error: unknown, fallback: string) =>
    setOutcome({ kind: "refused", text: teamErrorText(error, fallback) });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const address = cleaned(email);
    if (!EMAIL.test(address)) {
      setOutcome({ kind: "refused", text: "Enter a valid email." });
      return;
    }
    setBusy(true);
    setOutcome(null);
    try {
      const { inviteId, inviteUrl } = await onCreate({ email: address, role });
      finish(address, emailOn ? { kind: "invited", email: address, inviteId } : { kind: "link", inviteId, url: inviteUrl });
    } catch (error) {
      const open = openInviteFrom(error);
      if (open) setOutcome({ kind: "open", email: address, ...open });
      else refuse(error, "Couldn't create the invite. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <SettingsGroupHeader
        title="Invite someone"
        description={
          emailOn
            ? "They get an email with a button to join."
            : "Creates a link for that email. No email is sent: copy the link and send it yourself."
        }
      />
      <SettingsCard>
        <form
          onSubmit={submit}
          data-unsaved={email !== "" || undefined}
          className="flex flex-wrap items-center gap-2 p-4"
          aria-label="Invite someone"
        >
          <Input
            name="email"
            type="email"
            placeholder="name@company.com"
            value={email}
            onChange={(event) => edit(event.target.value)}
            className="min-w-48 flex-1 max-sm:basis-full"
            aria-label="Email"
          />
          <RolePicker label="Role" value={role} roles={INVITE_ROLES} onChange={setRole} className="h-9" />
          <Button type="submit" disabled={busy} className="max-sm:ml-auto">
            {emailOn ? (busy ? "Sending" : "Send invite") : busy ? "Creating" : "Create invite link"}
          </Button>
          {outcome?.kind === "refused" && (
            <p role="alert" className="basis-full text-[13px] text-destructive">
              {outcome.text}
            </p>
          )}
          {outcome?.kind === "open" && (
            <OpenInviteNotice
              email={outcome.email}
              inviteId={outcome.inviteId}
              emailOn={emailOn}
              onResend={(inviteId) =>
                void onResend(inviteId).then(
                  () => finish(outcome.email, { kind: "invited", email: outcome.email, inviteId }),
                  (error) => refuse(error, "Couldn't send that invite again. Try again."),
                )
              }
              getLink={getLink}
              onBlocked={(inviteId, url) => setOutcome({ kind: "link", inviteId, url })}
            />
          )}
          {outcome?.kind === "invited" && (
            <p role="status" className="basis-full text-[13px] text-muted-foreground">
              Invited {outcome.email}.
            </p>
          )}
        </form>
        {outcome?.kind === "link" && <InviteLinkResult url={outcome.url} />}
      </SettingsCard>
    </section>
  );
}

function OpenInviteNotice({
  email,
  inviteId,
  emailOn,
  onResend,
  getLink,
  onBlocked,
}: {
  email: string;
  inviteId: InviteId | null;
  emailOn: boolean;
  /** Replaces this notice with how it went. */
  onResend: (inviteId: InviteId) => void;
  getLink: (inviteId: InviteId) => Promise<string>;
  onBlocked: (inviteId: InviteId, link: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="alert" className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
      <span className="[overflow-wrap:anywhere]">
        {email} already has an open invite{inviteId ? "." : ". Only an owner can change it."}
      </span>
      {inviteId && emailOn && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onResend(inviteId);
          }}
        >
          Resend
        </Button>
      )}
      {inviteId && !emailOn && (
        <CopyInviteLink
          variant="outline"
          getLink={() => getLink(inviteId)}
          onBlocked={(link) => onBlocked(inviteId, link)}
        />
      )}
    </div>
  );
}

export function InviteLinkResult({ url, className }: { url: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className={cn("flex flex-wrap items-center gap-2 p-4", className)}>
      <Input readOnly value={url} aria-label="Invite link" className="min-w-48 flex-1 font-mono text-[12px]" />
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => {},
          );
        }}
      >
        {copied ? <IconCheck /> : <IconCopy />}
        {copied ? "Copied" : "Copy link"}
      </Button>
      <p className="basis-full text-[12.5px] text-muted-foreground">
        Anyone with this link can join as the invited email after signing in with it.
      </p>
    </div>
  );
}
