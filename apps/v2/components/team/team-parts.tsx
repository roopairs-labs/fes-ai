"use client";

import { useId, useState, type ReactNode } from "react";

import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AccessRequestRow, Placement, WorkspaceOption } from "@/lib/team-api";
import { INVITE_ROLES } from "@/lib/team-list";
import { usePlaceInList } from "@/lib/use-place-in-list";
import { RolePicker, SELECT } from "./role-picker";

/* The Team page's pieces, presentational so tests render them directly.
   team-view.tsx wires them to Convex. Workspaces are per Service Company:
   owners and admins manage their own people here; access requests from new
   people are the platform admin's call. */

export const OWNER_RULES =
  "Owners and admins can invite people and change roles. Only an owner can change or remove another owner. Nobody can change their own role here.";

/** People are in it, and none of them is an owner. */
const needsOwner = ({ hasOwner, memberCount }: WorkspaceOption) => !hasOwner && memberCount > 0;

/** The companies someone can join. The ones that need an owner come first. The
 *  platform workspace isn't one: it seats platform admins only. */
export function companyChoices(workspaces: WorkspaceOption[]) {
  return workspaces
    .filter(({ kind }) => kind !== "platform")
    .sort((a, b) => Number(needsOwner(b)) - Number(needsOwner(a)))
    .map((workspace) => {
      const note = workspace.memberCount === 0 ? "Empty" : needsOwner(workspace) ? "No owner" : workspace.ownerEmail;
      return { workspaceId: workspace.workspaceId, label: note ? `${workspace.name} (${note})` : workspace.name };
    });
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
  const personId = useId();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState(request.company ?? "");
  const companies = companyChoices(workspaces);
  const [workspaceId, setWorkspaceId] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const chosen = companies.find((company) => company.workspaceId === workspaceId);
  const canApprove = mode === "new" ? name.trim().length > 0 : Boolean(chosen);

  return (
    <div
      role="group"
      aria-labelledby={personId}
      tabIndex={-1}
      className="p-4 outline-none first:rounded-t-lg last:rounded-b-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      data-request={request.email}
    >
      {/* Apart from each other: a name can be in a script that runs the other way. */}
      <div id={personId} className="text-sm font-medium">
        <bdi>{request.name}</bdi>{" "}
        <bdi className="font-normal text-muted-foreground">{request.email}</bdi>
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
              {companies.map((company) => (
                <option key={company.workspaceId} value={company.workspaceId}>
                  {company.label}
                </option>
              ))}
            </select>
            {onLoadMoreWorkspaces && (
              <Button variant="ghost" onClick={onLoadMoreWorkspaces}>
                Load more workspaces
              </Button>
            )}
            <RolePicker label="Role" value={role} roles={INVITE_ROLES} onChange={setRole} className="h-9" />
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
  /** Undefined while they load. */
  requests: AccessRequestRow[] | undefined;
  workspaces: WorkspaceOption[];
  onDecide: (request: AccessRequestRow, decision: "approve" | "deny", placement?: Placement) => void;
  onLoadMoreWorkspaces?: () => void;
}) {
  const place = usePlaceInList<HTMLDivElement>();
  return (
    <section>
      <SettingsGroupHeader
        title="Access requests"
        description="New people asking to join the beta. Approve as a new company (they become its owner) or add them to an existing workspace."
      />
      <SettingsCard>
        <div {...place} className="divide-y divide-border">
          {!requests?.length ? (
            <div tabIndex={-1} className="p-4 text-[13px] text-muted-foreground outline-none">
              <p>{requests ? "No requests waiting." : "Loading requests"}</p>
            </div>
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
        </div>
      </SettingsCard>
    </section>
  );
}

export function TeamPageFrame({
  title,
  description,
  status,
  children,
}: {
  title: string;
  description: string;
  /** Beside the title: anything about the page as a whole. */
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6">
      <div className="mx-auto h-fit w-full max-w-3xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        <header className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
            {status}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </header>
        <div className="flex flex-col gap-8">{children}</div>
      </div>
    </div>
  );
}
