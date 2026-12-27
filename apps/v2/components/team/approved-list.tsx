"use client";

import type { ComponentProps } from "react";

import { SettingsCard, SettingsGroupHeader } from "@/components/settings/settings-rows";
import type { ApprovedRow } from "@/lib/team-api";
import { InvitedList } from "./invited-list";

type Actions = Pick<
  ComponentProps<typeof InvitedList<ApprovedRow>>,
  "emailOn" | "onResend" | "onCancel" | "getLink"
>;

/** People our staff let in who haven't joined yet. A new workspace has nobody
 *  in it who could send the invite again, so that's done here. */
export function ApprovedList({ people, ...actions }: { people: ApprovedRow[] } & Actions) {
  return (
    <section>
      <SettingsGroupHeader
        title="Approved, not joined yet"
        description="They're in once they accept their invite. Cancel one to put the request back in the list above."
      />
      <SettingsCard>
        {/* We may do anything an owner may, except give another role: that means approving again. */}
        <InvitedList
          invites={people}
          role="owner"
          about={({ name, email, workspaceName }) => ({ name, lines: [email, workspaceName] })}
          {...actions}
        />
      </SettingsCard>
    </section>
  );
}
