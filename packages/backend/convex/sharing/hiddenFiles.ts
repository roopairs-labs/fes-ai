import type { Doc } from "../_generated/dataModel";

type SentFile = NonNullable<Doc<"messages">["attachments"]>[number];

/**
 * What a shared chat says about the photos and files sent with a question.
 * They stay private, so it is only that each was there and whether it was a
 * photo: no name, size, link or contents.
 */
export function hiddenFiles({ role, attachments = [] }: Pick<Doc<"messages">, "role" | "attachments">): SentFile[] {
  if (role !== "user") return [];
  return attachments.map(({ type }, index) => ({
    id: `hidden-${index + 1}`,
    ...(type.startsWith("image/") ? { name: "Photo", type: "image/*" } : { name: "File", type: "" }),
    size: 0,
    skippedReason: "Hidden in shared chats",
  }));
}
