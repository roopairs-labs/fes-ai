"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  assignableRoles,
  canRemoveMember,
  isTeamAdmin,
  lockedReason,
  teamErrorText,
  ROLE_LABELS,
  type TeamMemberRow,
  type TeamRole,
} from "@/lib/team-access";
import type { AccessRequestRow, InviteRow, Placement, WorkspaceOption } from "@/lib/team-api";
import { MemberAccessAction } from "./member-access-dialog";

/* The Team page's pieces, presentational so tests render them directly.
   team-view.tsx wires them to Convex. Workspaces are per Service Company:
   owners and admins manage their own people here; access requests from new
   people are the platform admin's call. */

type Actor = { userId: string; role: TeamRole };

export const OWNER_RULES =
  "Owners and admins can invite people and change roles. Only an owner can change or remove another owner. Nobody can change their own role here.";

export const SELECT =
  "h-8 rounded-lg bg-transparent px-2 text-[13px] ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function MembersTable({
  members,
  actor,
  onSetRole,
  onRemove,
}: {
  members: TeamMemberRow[];
  actor: Actor;
  onSetRole: (row: TeamMemberRow, role: TeamRole) => void;
  /** May return a promise that rejects when the removal failed. */
  onRemove: (row: TeamMemberRow) => void | Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState<TeamMemberRow | null>(null);
  /* Removal round-trips to Convex before the row disappears; until then the
     row says so instead of looking like nothing happened. */
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  /* Removal is a soft delete and a re-invited member comes back on the same
     membership id, so forget an id once its row has left the list. Adjusting
     state while rendering (React's "previous props" pattern), not in an
     effect, so the returning row never renders as Removing…. */
  const listedIds = members.map((row) => row.membershipId).join(",");
  const [seenIds, setSeenIds] = useState(listedIds);
  if (listedIds !== seenIds) {
    setSeenIds(listedIds);
    const listed = new Set(members.map((row) => row.membershipId));
    if ([...removing].some((id) => !listed.has(id))) {
      setRemoving(new Set([...removing].filter((id) => listed.has(id))));
    }
  }
  const startRemove = (row: TeamMemberRow) => {
    setRemoving((prev) => new Set(prev).add(row.membershipId));
    const done = () =>
      setRemoving((prev) => {
        const next = new Set(prev);
        next.delete(row.membershipId);
        return next;
      });
    // Success leaves it set: the row itself goes away when Convex updates.
    void Promise.resolve(onRemove(row)).catch(done);
  };
  const admin = isTeamAdmin(actor.role);
  return (
    <section>
      <SettingsGroupHeader title="Members" description={admin ? OWNER_RULES : "The people on your team."} />
      <SettingsCard className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="text-[12px] text-muted-foreground">
            <tr>
              <th className="px-4 py-2 font-medium">Name</th>
              <th className="px-4 py-2 font-medium">Email</th>
              <th className="px-4 py-2 font-medium">Role</th>
              {admin && <th className="px-4 py-2 font-medium sr-only">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {members.map((row) => {
              const roles = assignableRoles(actor, row);
              const removable = canRemoveMember(actor, row);
              const reason = lockedReason(actor, row);
              return (
                <tr key={row.membershipId} data-member={row.email}>
                  <td className="px-4 py-2.5 font-medium">{row.name || row.email.split("@")[0]}</td>
                  <td className="px-4 py-2.5 break-all text-muted-foreground">{row.email}</td>
                  <td className="px-4 py-2.5">
                    {roles.length > 0 ? (
                      <select
                        aria-label={`Role for ${row.email}`}
                        className={SELECT}
                        value={row.role}
                        disabled={removing.has(row.membershipId)}
                        onChange={(event) => onSetRole(row, event.target.value as TeamRole)}
                      >
                        {roles.includes(row.role) ? null : <option value={row.role}>{ROLE_LABELS[row.role]}</option>}
                        {roles.map((role) => (
                          <option key={role} value={role}>
                            {ROLE_LABELS[role]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span data-role-locked>{ROLE_LABELS[row.role]}</span>
                    )}
                  </td>
                  {admin && (
                    <td className="px-4 py-2.5 text-right">
                      <MemberAccessAction row={row} />
                      {removable ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={removing.has(row.membershipId)}
                          onClick={() => setConfirming(row)}
                        >
                          {removing.has(row.membershipId) ? "Removing…" : "Remove"}
                        </Button>
                      ) : (
                        reason && <span className="text-[12px] text-muted-foreground">{reason}</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </SettingsCard>
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title="Remove from team?"
        message={
          confirming
            ? `${confirming.email} loses access to this team's chats and requests. You can invite them again later.`
            : ""
        }
        confirmLabel="Remove"
        destructive
        onConfirm={() => {
          if (confirming) startRemove(confirming);
        }}
      />
    </section>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InviteForm({
  onCreate,
}: {
  onCreate: (args: { email: string; role: "admin" | "member" }) => Promise<{ inviteUrl: string }>;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!EMAIL.test(clean)) {
      setError("Enter a valid email.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { inviteUrl } = await onCreate({ email: clean, role });
      setLink(inviteUrl);
      setEmail("");
    } catch (err) {
      setError(teamErrorText(err, "Couldn't create the invite."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <SettingsGroupHeader
        title="Invite someone"
        description="Creates a link for that email. No email is sent: copy the link and send it yourself."
      />
      <SettingsCard>
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2 p-4" aria-label="Invite someone">
          <Input
            name="email"
            type="email"
            placeholder="name@company.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="min-w-48 flex-1"
            aria-label="Email"
          />
          <select
            name="role"
            aria-label="Role"
            className={SELECT + " h-9"}
            value={role}
            onChange={(event) => setRole(event.target.value as "admin" | "member")}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <Button type="submit" disabled={busy}>
            {busy ? "Creating" : "Create invite link"}
          </Button>
          {error && (
            <p role="alert" className="basis-full text-[13px] text-destructive">
              {error}
            </p>
          )}
        </form>
        {link && <InviteLinkResult url={link} />}
      </SettingsCard>
    </section>
  );
}

export function InviteLinkResult({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 p-4">
      <Input readOnly value={url} aria-label="Invite link" className="min-w-48 flex-1 font-mono text-[12px]" />
      <Button
        variant="outline"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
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

export function PendingInvites({ invites, onRevoke }: { invites: InviteRow[]; onRevoke: (invite: InviteRow) => void }) {
  const open = invites.filter((invite) => invite.status === "valid");
  if (open.length === 0) return null;
  return (
    <section>
      <SettingsGroupHeader title="Open invites" />
      <SettingsCard>
        {open.map((invite) => (
          <div key={invite.inviteId} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1 break-all">{invite.email}</span>
            <span className="text-muted-foreground">{ROLE_LABELS[invite.role]}</span>
            <Button variant="ghost" size="sm" onClick={() => onRevoke(invite)}>
              Revoke
            </Button>
          </div>
        ))}
      </SettingsCard>
    </section>
  );
}

/** One access request with the platform admin's three choices. */
export function AccessRequestCard({
  request,
  workspaces,
  onDecide,
  onLoadMoreWorkspaces,
}: {
  request: AccessRequestRow;
  workspaces: WorkspaceOption[];
  onDecide: (decision: "approve" | "deny", placement?: Placement) => void;
  /** Present while the server has more workspaces than are loaded. */
  onLoadMoreWorkspaces?: () => void;
}) {
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState(request.company ?? "");
  /* The platform workspace seats platform admins only; people join companies. */
  const companies = workspaces.filter((workspace) => workspace.kind !== "platform");
  const [workspaceId, setWorkspaceId] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const chosen = companies.find((company) => company.workspaceId === workspaceId);
  const canApprove = mode === "new" ? name.trim().length > 0 : Boolean(chosen);

  return (
    <div className="p-4" data-request={request.email}>
      <div className="text-sm font-medium">
        {request.name} <span className="font-normal text-muted-foreground">{request.email}</span>
      </div>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        {[request.company, request.role].filter(Boolean).join(" · ") || "No company given"}
      </p>
      {request.note && <p className="mt-1 text-[13px]">{request.note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
        <label className="flex items-center gap-1.5">
          <input type="radio" name={`place-${request.requestId}`} checked={mode === "new"} onChange={() => setMode("new")} />
          New company
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            name={`place-${request.requestId}`}
            checked={mode === "existing"}
            onChange={() => setMode("existing")}
            disabled={companies.length === 0}
          />
          Existing workspace
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {mode === "new" ? (
          <Input
            aria-label="Company workspace name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Company name"
            className="min-w-48 flex-1"
          />
        ) : (
          <>
            <select
              aria-label="Workspace"
              className={SELECT + " h-9 min-w-48 flex-1"}
              value={workspaceId}
              onChange={(event) => setWorkspaceId(event.target.value)}
            >
              <option value="" disabled>Choose a company</option>
              {companies.map((workspace) => (
                <option key={workspace.workspaceId} value={workspace.workspaceId}>
                  {workspace.name}{workspace.ownerEmail ? ` (${workspace.ownerEmail})` : ""}
                </option>
              ))}
            </select>
            {onLoadMoreWorkspaces && (
              <Button variant="ghost" onClick={onLoadMoreWorkspaces}>
                Load more workspaces
              </Button>
            )}
            <select
              aria-label="Role"
              className={SELECT + " h-9"}
              value={role}
              onChange={(event) => setRole(event.target.value as "admin" | "member")}
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </>
        )}
        <Button
          disabled={!canApprove}
          onClick={() => {
            if (mode === "existing" && !chosen) return;
            onDecide(
              "approve",
              mode === "new"
                ? { kind: "new_workspace", name: name.trim() }
                : { kind: "existing_workspace", workspaceId: chosen!.workspaceId, role },
            );
          }}
        >
          {mode === "new" ? "Approve as owner" : "Approve"}
        </Button>
        <Button variant="ghost" onClick={() => onDecide("deny")}>
          Deny
        </Button>
      </div>
    </div>
  );
}

export function AccessRequestsPanel({
  requests,
  workspaces,
  onDecide,
  onLoadMoreWorkspaces,
}: {
  requests: AccessRequestRow[];
  workspaces: WorkspaceOption[];
  onDecide: (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) => void;
  onLoadMoreWorkspaces?: () => void;
}) {
  return (
    <section>
      <SettingsGroupHeader
        title="Access requests"
        description="New people asking to join the beta. Approve as a new company (they become its owner) or add them to an existing workspace."
      />
      <SettingsCard>
        {requests.length === 0 ? (
          <p className="p-4 text-[13px] text-muted-foreground">No requests waiting.</p>
        ) : (
          requests.map((request) => (
            <AccessRequestCard
              key={request.requestId}
              request={request}
              workspaces={workspaces}
              onLoadMoreWorkspaces={onLoadMoreWorkspaces}
              onDecide={(decision, placement) => onDecide(request, decision, placement)}
            />
          ))
        )}
      </SettingsCard>
    </section>
  );
}

export function TeamPageFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6">
      <div className="mx-auto h-fit w-full max-w-3xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        <header className="mb-6">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </header>
        <div className="flex flex-col gap-8">{children}</div>
      </div>
    </div>
  );
}
