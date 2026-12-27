/* A store listing is read by an admin once, then by everyone who installs it
   and by their chats. What gets saved is what the approval page can show. */

/** Characters that never show on screen, apart from ordinary white space. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\uFFFC]|(?!\s)\p{Cc}/gu;

/** Text that keeps its line breaks, like a skill's instructions. */
export function shownText(raw: string): string {
  return raw.replace(UNSEEN, "").trim();
}

/** Text that belongs on one line, like a name or a description. */
export function shownLine(raw: string): string {
  return shownText(raw).replace(/\s+/g, " ");
}

/** Marks that set which way the text after them runs. */
export const DIRECTION_MARKS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** For names of people and workspaces: one line that leaves the words next to
 *  it alone. It keeps the other unseen characters, unlike shownLine, because
 *  Persian and Sinhala names and many emoji are spelled with them. */
export function plainLine(raw: string): string {
  return raw.replace(DIRECTION_MARKS, "").replace(/\s+/g, " ").trim();
}
