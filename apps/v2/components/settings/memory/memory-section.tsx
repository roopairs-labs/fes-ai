"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { IconBrain, IconLogin2, IconSparkles } from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { useModelAccess } from "@/lib/model-access";
import { useMemories, useMemorySources } from "@/lib/user-memory";
import { useView } from "@/lib/view";
import { SettingsCard, SettingsHeader, SettingsRow } from "../settings-rows";
import { ForgetEverythingCard } from "./forget-everything-card";
import { MemoriesCard } from "./memories-card";
import { SourcesCard } from "./sources-card";
import { SupermemoryToggle } from "./supermemory-toggle";

/* The Memory tab. The switch up top decides whether Whirl reads or writes
   memory at all; everything under it manages what's already stored, which
   matters just as much when the switch is off.

   A plan check is needed only if the deployment gates memory. While the
   answer is unknown, don't flash an upsell at a paying user. */

export function MemorySection() {
  const { user, isLoaded } = useUser();
  const { isPaid, locks } = useModelAccess();
  const { planGates } = useDeploymentFeatures();
  const { openPricing } = useView();
  const [authOpen, setAuthOpen] = useState(false);

  const waiting = isPaid === null && (planGates === undefined || planGates.memory);
  const canUseMemory = !waiting && !locks.memory;
  const memories = useMemories(canUseMemory);
  const sources = useMemorySources(canUseMemory);

  const signedOut = isLoaded && !user;

  return (
    <>
      <SettingsHeader
        title="Memory"
        description="What FES AI remembers about you between chats."
      />
      {/* Roomy gaps: each group is heading + card, and the whitespace is
          what tells them apart — matching the Integrations tab. */}
      <div className="flex flex-col gap-9">
        {signedOut ? (
          <SettingsCard>
            <SettingsRow
              icon={IconLogin2}
              title="You're signed out"
              description="Sign in to let FES AI remember things about you between chats."
              control={
                <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                  Sign in
                </Button>
              }
            />
          </SettingsCard>
        ) : locks.memory ? (
          <SettingsCard>
            <SettingsRow
              icon={IconBrain}
              title="Memory needs a paid plan"
              description="FES AI remembers things you mention, like the equipment you have, and uses them in new chats. You can change or delete anything it remembers."
              control={
                <Button onClick={openPricing}>
                  <IconSparkles size={15} stroke={2} />
                  See plans
                </Button>
              }
            />
          </SettingsCard>
        ) : waiting ? (
          /* Plan still unknown — hold the shape rather than guess. */
          <>
            <Skeleton className="h-[92px] rounded-lg" />
            <Skeleton className="h-44 rounded-lg" />
          </>
        ) : (
          <>
            <SettingsCard>
              <SettingsRow
                title="Use memory"
                description="Let FES AI use what it remembers about you and save new things from your chats. Turning this off stops both, and deletes nothing."
                control={<SupermemoryToggle />}
              />
            </SettingsCard>

            <MemoriesCard store={memories} />
            <SourcesCard store={sources} />
            <ForgetEverythingCard
              onCleared={() => {
                memories.clear();
                sources.clear();
              }}
            />
          </>
        )}
      </div>
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </>
  );
}
