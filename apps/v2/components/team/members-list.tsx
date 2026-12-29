"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  assignableRoles,
  canRemoveMember,
  isTeamAdmin,
  lockedReason,
  ROLE_LABELS,
  type TeamMemberRow,
  type TeamRole,
} from "@/lib/team-access";
import { MemberAccessAction } from "./member-access-dialog";
import { memberDisplayName } from "./member-access-model";
import { PersonRow, RowNote } from "./person-row";
import { RolePicker } from "./role-picker";

export type Actor = { userId: string; role: TeamRole };

type Changes = {
  /** Both may return a promise that rejects when the server refused. */
  onSetRole: (row: TeamMemberRow, role: TeamRole) => void | Promise<unknown>;
  onRemove: (row: TeamMemberRow) => void | Promise<unknown>;
};

export function MembersList({ members, ...rest }: { members: TeamMemberRow[]; actor: Actor } & Changes) {
  return (
    <ul className="divide-y divide-border">
      {members.map((row) => (
        <MemberRow key={row.membershipId} row={row} {...rest} />
      ))}
    </ul>
  );
}

function MemberRow({ row, actor, onSetRole, onRemove }: { row: TeamMemberRow; actor: Actor } & Changes) {
  /* What is on its way to the server. The row says so until Convex answers,
     instead of looking like nothing happened. */
  const [saving, setSaving] = useState<TeamRole | null>(null);
  const [removing, setRemoving] = useState(false);
  const [asking, setAsking] = useState<"remove" | "owner" | null>(null);
  /* Kept while the dialog fades out, so its words don't change under it. */
  const [question, setQuestion] = useState<"remove" | "owner">("remove");

  const name = memberDisplayName(row);
  const roles = assignableRoles(actor, row);

  const ask = (about: "remove" | "owner") => {
    setQuestion(about);
    setAsking(about);
  };
  const save = (role: TeamRole) => {
    setSaving(role);
    void Promise.resolve(onSetRole(row, role))
      .catch(() => {})
      .finally(() => setSaving(null));
  };
  const remove = () => {
    setRemoving(true);
    // Success leaves it set: the row itself goes away when Convex updates.
    void Promise.resolve(onRemove(row)).catch(() => setRemoving(false));
  };

  return (
    <>
      <PersonRow
        name={name}
        detail={row.email}
        role={
          roles.length > 0 ? (
            <RolePicker
              label={`Role for ${row.email}`}
              value={saving ?? row.role}
              roles={roles}
              saving={saving !== null}
              disabled={removing}
              onChange={(role) => (role === "owner" ? ask("owner") : save(role))}
            />
          ) : (
            ROLE_LABELS[row.role]
          )
        }
        actions={
          isTeamAdmin(actor.role) ? (
            <>
              <MemberAccessAction row={row} />
              {canRemoveMember(actor, row) ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={removing}
                  aria-label={`Remove ${name}`}
                  onClick={() => ask("remove")}
                >
                  {removing ? "Removing…" : "Remove"}
                </Button>
              ) : (
                <RowNote>{lockedReason(actor, row)}</RowNote>
              )}
            </>
          ) : undefined
        }
      />
      {roles.length > 0 && (
        <ConfirmDialog
          open={asking !== null}
          onOpenChange={(open) => {
            if (!open) setAsking(null);
          }}
          {...(question === "owner"
            ? {
                title: "Make them an owner?",
                message: `${row.email} will be able to change or remove anyone in this workspace, including you.`,
                confirmLabel: "Make owner",
                onConfirm: () => save("owner"),
              }
            : {
                title: "Remove from team?",
                message: `${row.email} loses access to this workspace. Their own saved chats stay in their account. This also disconnects their apps. Any model keys they saved are deleted. You can invite them again later.`,
                confirmLabel: "Remove",
                destructive: true,
                onConfirm: remove,
              })}
        />
      )}
    </>
  );
}
