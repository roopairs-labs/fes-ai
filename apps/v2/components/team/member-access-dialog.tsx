"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueries, type RequestForQueries } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { MODULE_KEYS, type ModuleKey } from "@/lib/module-preferences";
import { teamErrorText, type TeamMemberRow } from "@/lib/team-access";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { useTeamAccess } from "@/lib/team-context";
import { showToast } from "@/lib/toasts";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import {
  accessKey,
  beginSave,
  canEditMemberAccess,
  CHANGED_TEXT,
  closedFailureText,
  endSave,
  LOAD_ERROR,
  memberAccessView,
  memberDisplayName,
  SAVE_ERROR,
  saveMatches,
  type AccessTarget,
  type MemberAccessAnswer,
  type ModuleSaves,
} from "./member-access-model";
import { MemberAccessPanel } from "./member-access-panel";
import { pendingSave, runSave, watchSave, type PendingSave } from "./member-access-saves";

/* The Members table's Access button and its dialog. Nothing is read until
   the dialog opens, and then only this one person's answer, so the table
   never runs a query per row. The dialog belongs to one workspace, actor
   and member: when any of them changes it closes. A save still on its way
   when the dialog goes away stays quiet on success and says so in a toast
   if it failed, so closing early never hides an error. */

export function MemberAccessAction({ row }: { row: TeamMemberRow }) {
  const workspace = useTeamAccess()?.member;
  const actor = useWorkspaceModules();
  if (actor.kind !== "ready" || !workspace || actor.workspaceId !== workspace.workspaceId ||
      actor.role !== workspace.role || actor.role === "member") return null;
  const workspaceId = actor.workspaceId;
  const target = { workspaceId, actorUserId: actor.userId, membershipId: row.membershipId, userId: row.userId };
  return <AccessDialog email={row.email} key={accessKey(target)} target={target} name={memberDisplayName(row)}
    workspaceName={workspace.workspaceName ?? "this workspace"} eligible={canEditMemberAccess({ actor, row, workspaceId })} />;
}

function AccessDialog({ target, name, workspaceName, eligible, email }: {
  email: string;
  target: AccessTarget; name: string; workspaceName: string; eligible: boolean;
}) {
  const [open, setOpen] = useState(false);

  /* Losing the right to edit hides the button; an open dialog stays so the
     server's answer can say why, and closes as usual. */
  if (!eligible && !open) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="ghost" size="sm" aria-label={`Access for ${email}`}>
            Access
          </Button>
        }
      />
      <DialogContent className="top-[6vh] max-h-[88dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="leading-5 [overflow-wrap:anywhere]">Access for {name}</DialogTitle>
          <DialogDescription className="text-[13px] [overflow-wrap:anywhere]">
            Choose what {name} can use in {workspaceName}. This doesn&apos;t change their role.
          </DialogDescription>
        </DialogHeader>
        <div className="mt-3">
          <MemberAccessBody target={target} name={name} />
        </div>
        <DialogFooter className="pt-3">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MemberAccessBody({ target, name }: { target: AccessTarget; name: string }) {
  const requests = useMemo<RequestForQueries>(
    () => ({
      member: {
        query: api.workspaceModules.member,
        args: { membershipId: target.membershipId as Id<"memberships"> },
      },
    }),
    [target.membershipId],
  );
  /* useQueries hands a failure back instead of throwing it into the page. */
  const answer = useQueries(requests).member as MemberAccessAnswer | Error | undefined;
  const view = memberAccessView(answer, target, (error) => teamErrorText(error, LOAD_ERROR));
  const setMember = useMutation(api.workspaceModules.setMember);

  const scope = accessKey(target);
  /* A save started before the dialog was last closed still shows as saving
     and keeps its module locked until it settles. */
  const [adopted] = useState(() =>
    MODULE_KEYS.flatMap((key) => {
      const save = pendingSave(`${scope}:${key}`);
      return save ? [{ key, save }] : [];
    }),
  );
  const [saves, setSaves] = useState<ModuleSaves>(() =>
    adopted.reduce((current, { key, save }) => beginSave(current, key, save.enabled), {}),
  );
  const stops = useRef(new Map<ModuleKey, () => void>());

  const follow = (key: ModuleKey, save: PendingSave) => {
    stops.current.get(key)?.();
    stops.current.set(key, watchSave(save, (failure) => setSaves((current) => endSave(current, key, failure))));
  };

  useEffect(() => {
    const running = stops.current;
    for (const { key, save } of adopted) follow(key, save);
    return () => {
      for (const stop of running.values()) stop();
      running.clear();
    };
    // Runs once per mount: the parent keys this body by `scope`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (module: ModuleKey, enabled: boolean) => {
    if (view.kind !== "ready") return;
    const started = runSave(
      `${scope}:${module}`,
      enabled,
      async () => {
        try {
          const saved = await setMember({
            expectedWorkspaceId: target.workspaceId as Id<"workspaces">,
            expectedActorUserId: target.actorUserId,
            targetMembershipId: target.membershipId as Id<"memberships">,
            targetUserId: target.userId,
            module,
            enabled,
          });
          return saveMatches(saved, target) ? undefined : CHANGED_TEXT;
        } catch (error) {
          return teamErrorText(error, SAVE_ERROR);
        }
      },
      (failure) => showToast(closedFailureText(name, module, failure)),
    );
    if (!started) return; // that module is already saving
    setSaves((current) => beginSave(current, module, enabled));
    follow(module, started);
  };

  return (
    <MemberAccessPanel
      name={name}
      view={view}
      saves={saves}
      onToggle={toggle}
    />
  );
}
