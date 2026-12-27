import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@whirl/backend/convex/_generated/api";
import {
  IconMail,
  IconMailCog,
  IconMailX,
  IconPencil,
  IconToggleRight,
  IconUserMinus,
  IconUserPlus,
  IconUserShield,
  type Icon,
} from "@tabler/icons-react";

import { MODULES } from "@/lib/module-preferences";
import { AS_ROLE, ROLE_LABELS, type TeamRole } from "@/lib/team-access";
import { formatRowDate } from "@/lib/usage-data";

/** One line of the audit log, as the server sends it. */
export type Change = FunctionReturnType<typeof api.workspaceEvents.log.list>["page"][number];

const roleWord = (role: TeamRole) => ROLE_LABELS[role].toLowerCase();

/** A tab can be older than a module that was added since. */
function moduleWord(key: string): string {
  const known: Record<string, { label: string } | undefined> = MODULES;
  return known[key]?.label ?? "a module";
}

/** Someone's own words inside our sentence. bdi keeps a name that runs right to
 *  left from turning the words around it. */
function Name({ children }: { children: ReactNode }) {
  return <bdi className="font-medium">{children}</bdi>;
}

/** What happened, in one sentence. */
export function ChangeSentence({ change: { by, event } }: { change: Change }) {
  const actor = <Name>{by ? (by.name ?? "Someone") : "FES AI"}</Name>;
  const themselves = "userId" in event && event.userId === by?.userId;
  const person = "userId" in event && <Name>{event.name ?? "Someone"}</Name>;

  switch (event.kind) {
    case "member_joined":
      return themselves || !by ? (
        <>
          {person} joined as {AS_ROLE[event.role]}
        </>
      ) : (
        <>
          {actor} added {person} as {AS_ROLE[event.role]}
        </>
      );
    case "member_left":
      return <>{person} left</>;
    case "member_removed":
      return (
        <>
          {actor} removed {person}
          {!by && " because their account was deleted"}
        </>
      );
    case "role_changed":
      return (
        <>
          {actor} changed {themselves ? "their own" : <>{person}&rsquo;s</>} role from {roleWord(event.from)} to{" "}
          {roleWord(event.to)}
        </>
      );
    case "invite_sent":
      return (
        <>
          {actor} invited <Name>{event.email}</Name> as {AS_ROLE[event.role]}
        </>
      );
    case "invite_role_changed":
      return (
        <>
          {actor} changed the invite for <Name>{event.email}</Name> from {roleWord(event.from)} to{" "}
          {roleWord(event.to)}
        </>
      );
    case "invite_cancelled":
      return (
        <>
          {actor} cancelled the invite for <Name>{event.email}</Name>
        </>
      );
    case "module_switched":
      return (
        <>
          {actor} turned {event.on ? "on" : "off"} {moduleWord(event.module)} for {person}
        </>
      );
    case "workspace_renamed":
      return (
        <>
          {actor} renamed the workspace from <Name>{event.from}</Name> to <Name>{event.to}</Name>
        </>
      );
    default:
      /* A tab from before a new kind of change was added. */
      return <>{actor} made a change</>;
  }
}

const ICONS: Record<Change["event"]["kind"], Icon> = {
  member_joined: IconUserPlus,
  member_left: IconUserMinus,
  member_removed: IconUserMinus,
  role_changed: IconUserShield,
  invite_sent: IconMail,
  invite_role_changed: IconMailCog,
  invite_cancelled: IconMailX,
  module_switched: IconToggleRight,
  workspace_renamed: IconPencil,
};

/** One row of the audit log: what happened and when. */
export function ChangeLine({ change }: { change: Change }) {
  const ChangeIcon = ICONS[change.event.kind] ?? IconPencil;
  return (
    <li className="flex gap-3 px-4 py-3">
      <ChangeIcon aria-hidden size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="text-sm/5 [overflow-wrap:anywhere]">
          <ChangeSentence change={change} />
        </p>
        <time dateTime={new Date(change.at).toISOString()} className="mt-0.5 block text-[12.5px] text-muted-foreground">
          {formatRowDate(change.at)}
        </time>
      </div>
    </li>
  );
}
