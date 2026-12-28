import type { Doc } from "../_generated/dataModel";
import { readableMessage } from "../agentKit/plainWords";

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
 * in apps/v2/lib/questions.ts), and those names are left out. They can be there
 * without the files, which a lock and older copies take off, and with words
 * added after them. So only words a person typed are left alone, and not the
 * answers they quote.
 */
export function sharedWords({ role, content, typed }: Pick<Doc<"messages">, "role" | "content" | "typed">): string {
  if (role !== "user") return content;
  return readableMessage(content)
    .split("\n")
    .map((line) => {
      if (typed && !line.startsWith(">")) return line;
      const from = line.indexOf("(attached: ");
      const to = line.lastIndexOf(")");
      return from < 0 || to < from ? line : `${line.slice(0, from)}(attached)${line.slice(to + 1)}`;
    })
    .join("\n");
}
