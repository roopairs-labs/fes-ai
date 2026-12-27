"use client";

import { useEffect, useState } from "react";
import { usePaginatedQuery } from "convex/react";

import { CopyField } from "@/components/copy-field";
import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import { ROLE_LABELS } from "@/lib/team-access";
import { teamApi, type WorkspaceWithoutOwner } from "@/lib/team-api";
import { cn } from "@/lib/utils";
import { PersonRow } from "./person-row";
import { SELECT } from "./role-picker";

/* Both match the server (membership/admin.ts): the most workspaces it checks
   per page, and the most people it lists for one of them. */
const PAGE_SIZE = 50;
const PEOPLE_MAX = 50;

/** For the platform admin: the workspaces with people in them and no owner.
 *  Shows nothing while there are none. */
export function WorkspacesWithoutOwner() {
  return (
    <SectionErrorBoundary label="Workspaces without an owner" variant="inline">
      <Loaded />
    </SectionErrorBoundary>
  );
}

function Loaded() {
  const { results, status, loadMore } = usePaginatedQuery(
    teamApi.listWithoutOwnerPage,
    {},
    { initialNumItems: PAGE_SIZE },
  );
  /* One can be on any page, and nobody would think to look for it. */
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(PAGE_SIZE);
  }, [status, loadMore]);
  return results.length > 0 ? <WithoutOwnerPanel workspaces={results} /> : null;
}

export function WithoutOwnerPanel({ workspaces }: { workspaces: WorkspaceWithoutOwner[] }) {
  return (
    <section>
      <SettingsGroupHeader
        title="Workspaces without an owner"
        description="Their only owner left or deleted their account. Ask the team who should take over, then choose that person here to get the command that makes them the owner."
      />
      <SettingsCard>
        <ul className="divide-y divide-border">
          {workspaces.map((workspace) => (
            <WithoutOwnerRow key={workspace.workspaceId} workspace={workspace} />
          ))}
        </ul>
      </SettingsCard>
    </section>
  );
}

type PersonLeft = WorkspaceWithoutOwner["people"][number];

/** The name comes last, so a long one can't push the address or role out of the picker. */
export function personLabel({ name, email, role }: PersonLeft): string {
  const person = `${email ?? "Email not known"}, ${ROLE_LABELS[role]}`;
  return name ? `${person} (${name})` : person;
}

function WithoutOwnerRow({ workspace: { name, people } }: { workspace: WorkspaceWithoutOwner }) {
  const [chosen, setChosen] = useState("");
  const next = people.find(({ membershipId }) => membershipId === chosen);
  return (
    <PersonRow
      name={name}
      badge="No owner"
      detail={people.length === 1 ? "1 person" : `${people.length}${people.length === PEOPLE_MAX ? "+" : ""} people`}
      role={
        <select
          aria-label={`New owner of ${name}`}
          className={cn(SELECT, "h-9 w-full sm:w-72")}
          value={next ? chosen : ""}
          onChange={(event) => setChosen(event.target.value)}
        >
          <option value="" disabled>
            Choose the new owner
          </option>
          {people.map((person) => (
            <option key={person.membershipId} value={person.membershipId}>
              {personLabel(person)}
            </option>
          ))}
        </select>
      }
    >
      {next && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <CopyField value={appointOwnerCommand(next.membershipId)} label="Command" action="Copy command" />
          <p className="basis-full text-[12.5px] text-muted-foreground">
            Run it in packages/backend, signed in to Convex. This row goes away once they&rsquo;re the owner.
          </p>
        </div>
      )}
    </PersonRow>
  );
}

/** The command above appointOwner in membership/accountEvents.ts, for the
 *  deployment this page reads. Its full name matters: --prod can end up on a
 *  local database. */
export function appointOwnerCommand(membershipId: string, convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL ?? ""): string {
  const deployment = /^https:\/\/([^./]+)\.(?:[^./]+\.)?convex\.cloud\b/.exec(convexUrl)?.[1] ?? "<name>";
  return `npx convex run --deployment ${deployment} membership/accountEvents:appointOwner '${JSON.stringify({ membershipId })}'`;
}
