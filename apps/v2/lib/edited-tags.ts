import type { FunctionArgs } from "convex/server";
import type { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { useMentionableIntegrationsResult } from "./integrations";
import { findMentionedTargets } from "./mentions";
import type { ChatMessage } from "./messages";
import { useMentionableSkillsResult } from "./skills-data";

export type EditedTags = Pick<
  FunctionArgs<typeof api.messages.updateUserMessage>,
  "integrations" | "skills"
>;

/** The apps and skills an edited message is tagged with, worked out from its
 *  new words the way the message box does. The server keeps the saved tags of
 *  a kind that's left out: one whose list hasn't loaded, or that the message
 *  has none of, before or after. */
export function useEditedTags(message: ChatMessage): (text: string) => EditedTags {
  const integrations = useMentionableIntegrationsResult(message.sealed === true);
  const skills = useMentionableSkillsResult();
  return (text) => {
    const tags: EditedTags = {};
    if (integrations.loaded) {
      const found = findMentionedTargets(text, integrations.targets);
      if (found.length > 0 || message.integrations?.length) {
        tags.integrations = found.map(({ serverId, name }) => ({ serverId: serverId as Id<"mcpServers">, name }));
      }
    }
    if (skills.loaded) {
      const found = findMentionedTargets(text, skills.targets);
      if (found.length > 0 || message.skills?.length) {
        tags.skills = found.map(({ serverId, name }) => ({ installId: serverId as Id<"skillInstalls">, name }));
      }
    }
    return tags;
  };
}
