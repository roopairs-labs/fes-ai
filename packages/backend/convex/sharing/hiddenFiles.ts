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

/**
 * What a shared chat shows of a message's words. A form's answer names the
 * files sent with it, such as "Plate: (attached: plate.jpg)" (serializeAnswers
 * in apps/v2/lib/questions.ts), and those names are left out. A copy made
 * before files had a label still has the names, but no attachments.
 */
export function sharedWords({
  role,
  content,
  attachments,
  fromSharedChat,
}: Pick<Doc<"messages">, "role" | "content" | "attachments" | "fromSharedChat">): string {
  if (role !== "user" || !(attachments?.length || fromSharedChat)) return content;
  return content
    .split("\n")
    .map((line) => {
      const names = line.endsWith(")") ? line.indexOf("(attached: ") : -1;
      return names < 0 ? line : `${line.slice(0, names)}(attached)`;
    })
    .join("\n");
}
