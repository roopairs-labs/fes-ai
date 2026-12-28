import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

type Message = Pick<Doc<"messages">, "role" | "attachments">;

/** A photo or file the owner sent in a chat: its name, and where it opens. */
export type OwnFile = { name: string; photo: boolean; links: string[] };

/** A picture that stands where a photo was, in a page or a drawing. */
const PHOTO_PLACEHOLDER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#8883"/>' +
    '<text x="160" y="94" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#888">Photo hidden in shared chats</text></svg>',
)}`;

/** The words a shared chat has where it leaves something out. */
export const hiddenNote = (name: string) => `${name}. Hidden in shared chats.`;

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The photos and files sent in a chat. They stay private when it is shared,
 *  so a shared chat takes them out of what it shows (withoutOwnFiles). */
export async function ownFilesIn(ctx: Pick<QueryCtx, "storage">, messages: Message[]): Promise<OwnFile[]> {
  const sent = messages.flatMap(({ role, attachments }) => (role === "user" ? (attachments ?? []) : []));
  return await Promise.all(
    sent.map(async ({ name, type, storageId, url }) => {
      const stored = storageId ? await ctx.storage.getUrl(storageId) : null;
      const links = [stored, url].filter((link): link is string => /^https?:/.test(link ?? ""));
      return { name, photo: type.startsWith("image/"), links: [...new Set(links)] };
    }),
  );
}

/** The names of files tagged with "@" in a question, as "@photo" or "@file". */
export function withoutTaggedNames(text: string, files: OwnFile[]): string {
  if (!text.includes("@")) return text;
  return [...files]
    .filter(({ name }) => name.trim())
    .sort((one, other) => other.name.length - one.name.length)
    .reduce(
      (words, { name, photo }) =>
        words.replace(new RegExp(`(?<![\\p{L}\\p{N}])@${literal(name)}(?![\\p{L}\\p{N}])`, "gu"), photo ? "@photo" : "@file"),
      text,
    );
}

/** A note's own full stop, where the writing goes on with its own. */
const SECOND_STOP = /(?<=(?:Photo|File)\. Hidden in shared chats)\.(?=\*?[.,;:!?])/g;

/** Writing with a note where it showed or linked one of the files. */
export function withoutOwnFiles(text: string, files: OwnFile[]): string {
  return files.reduce(
    (whole, { photo, links }) =>
      links.reduce((words, link) => {
        if (!words.includes(link)) return words;
        const note = hiddenNote(photo ? "Photo" : "File");
        const target = `\\(\\s*<?${literal(link)}:?>?(?:\\s[^)]*)?\\)`;
        const label = "\\[(?:[^\\[\\]\\\\]|\\\\.|\\[[^\\[\\]]*\\])*\\]";
        return words
          .replace(new RegExp(`!${label}${target}`, "g"), `*${note}*`)
          .replace(new RegExp(`${label}${target}`, "g"), `*${note}*`)
          .replaceAll(`<${link}:>`, note)
          .replaceAll(`<${link}>`, note)
          .replaceAll(link, note)
          .replace(SECOND_STOP, "");
      }, whole),
    text,
  );
}

/** Code with a stand-in where it loaded or linked one of the files. */
export function codeWithoutOwnFiles(code: string, files: OwnFile[]): string {
  return files.reduce(
    (whole, { photo, links }) =>
      links.reduce((rest, link) => {
        if (!rest.includes(link)) return rest;
        const target = new RegExp(`${literal(link)}(?::(?=["'\`\\s<>)]|$))?`, "g");
        return rest.replace(target, photo ? PHOTO_PLACEHOLDER : "#");
      }, whole),
    code,
  );
}
