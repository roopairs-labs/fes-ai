"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconBulbFilled, IconLogin2, IconSparkles } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { useModelAccess } from "@/lib/model-access";
import { useView } from "@/lib/view";
import { SettingsCard, SettingsHeader, SettingsRow } from "../settings-rows";
import { ReadyMadeSkills } from "./ready-made-skills";
import { SkillsCard } from "./skills-card";

/* Settings > Skills: instructions chats follow when they fit, written by the
   person or added from the approved ones. */

export function SkillsSection() {
  const { user, isLoaded } = useUser();
  const { isPaid } = useModelAccess();
  const { openPricing } = useView();
  const [authOpen, setAuthOpen] = useState(false);
  const signedOut = isLoaded && !user;

  return (
    <>
      <SettingsHeader
        title="Skills"
        description="Instructions FES AI follows when a chat calls for them, like how you want a quote or a weekly report laid out."
      />
      <div className="flex flex-col gap-9">
        {signedOut ? (
          <SettingsCard>
            <SettingsRow
              icon={IconLogin2}
              title="You're signed out"
              description="Sign in to add and manage your skills."
              control={
                <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                  Sign in
                </Button>
              }
            />
          </SettingsCard>
        ) : isPaid === false ? (
          <SettingsCard>
            <SettingsRow
              icon={IconBulbFilled}
              title="Skills are part of the paid plan"
              description="Upgrade to write your own and use them in chat."
              control={
                <Button onClick={openPricing}>
                  <IconSparkles size={15} stroke={2} />
                  See plans
                </Button>
              }
            />
          </SettingsCard>
        ) : (
          <SkillsCard />
        )}
        <ReadyMadeSkills onRequireAuth={signedOut ? () => setAuthOpen(true) : undefined} />
      </div>
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </>
  );
}
