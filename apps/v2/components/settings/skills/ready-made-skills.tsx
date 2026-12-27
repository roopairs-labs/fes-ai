"use client";

import { useEffect, useState } from "react";

import { SkillInstallModal } from "@/components/integrations/skill-install-modal";
import { StoreGrid } from "@/components/integrations/store-grid";
import { preloadImage } from "@/lib/image-cache";
import { useSkillStore } from "@/lib/skills-data";
import { groupByCategory } from "@/lib/store-categories";
import { SettingsGroupHeader } from "../settings-rows";

/* The approved skills anyone can add, by category. Nothing shows until there
   is one. ?s=<skill>, from a skill's copy-link button, opens straight into it;
   the address is then cleaned so refresh and back stay put. */

export function ReadyMadeSkills({ onRequireAuth }: { onRequireAuth?: () => void }) {
  const skills = useSkillStore();
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("s");
    if (!id) return;
    setOpenId(id);
    window.history.replaceState(null, "", "/settings/skills");
  }, []);

  useEffect(() => {
    for (const skill of skills ?? []) preloadImage(skill.logoUrl);
  }, [skills]);

  if (!skills || skills.length === 0) return null;
  return (
    <section>
      <SettingsGroupHeader title="Ready-made skills" description="Add one and chats can use it." />
      {groupByCategory(skills).map((group) => (
        <div key={group.title} className="mb-5 last:mb-0">
          <h3 className="mb-1.5 px-3 text-xs font-medium text-muted-foreground">{group.title}</h3>
          <StoreGrid
            items={group.items.map((skill) => ({
              id: skill.id,
              name: skill.name,
              description: skill.description ?? "",
              logoUrl: skill.logoUrl,
              iconSvg: skill.iconSvg,
              verified: skill.verified,
              state: skill.installed ? "installed" : "none",
            }))}
            onOpen={setOpenId}
          />
        </div>
      ))}
      <SkillInstallModal
        skill={skills.find((skill) => skill.id === openId) ?? null}
        onClose={() => setOpenId(null)}
        onRequireAuth={onRequireAuth}
      />
    </section>
  );
}
