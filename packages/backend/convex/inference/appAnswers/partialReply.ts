import type { Doubt } from "./notes";

/* The last word on a list that isn't all there. The model is told to say so, and
   FES AI says it too, from what the app sent. Nobody checks whether the model
   already did: words can't settle that, and saying it twice does no harm. */

/** What a reply may have to say about one app's answer. */
export type AppDoubt = { app: string; about: Doubt | "broken" | "unread" };

/** A number, or a word that counts or speaks for the whole list. A word too many
 *  costs a line nobody needed, and one too few hides that rows are missing. */
const COUNTS = new RegExp(
  [
    String.raw`\p{N}`,
    String.raw`\b(?:all|every\w*|each|any\w*|no|none|nothing|nobody|never|only|just|total\w*|sum|average|whole|entire\w*|full|complete\w*)\b`,
    String.raw`\b(?:most\w*|many|several|few\w*|some|more|less|least|both|half|couple|pair|single|once|twice|dozens?|hundreds?|thousands?|millions?)\b`,
    String.raw`\b(?:zero|one|two|three|five|ten|eleven|twelve|(?:four|six|seven|eight|nine)(?:teen|ty)?|thirteen|fifteen|eighteen|twenty|thirty|forty|fifty|eighty)\b`,
  ].join("|"),
  "iu",
);

const rows = (count: number) => (count === 1 ? "1 row" : `${count.toLocaleString("en-US")} rows`);
/** The name someone gave their app, as words and nothing else. */
const plainName = (app: string) => app.replace(/[^\p{L}\p{N} .,&'-]+/gu, " ").trim() || "The app";

function line({ app, about }: AppDoubt): string {
  const name = plainName(app);
  if (about === "broken") return `${name}'s answer broke off, so part of it may be missing.`;
  if (about === "unread") return `FES AI couldn't read ${name}'s answer, so no count or total here comes from it.`;
  const { completeness, sent } = about;
  if (completeness.state !== "partial") {
    return `There may be more than this: ${name} sent exactly ${rows(sent)} and doesn't say whether that's all.`;
  }
  // The rows of several lists in one answer say little by themselves.
  if (about.index > 0) return `This is only part of the list: ${name} has more than it sent.`;
  return completeness.total === undefined
    ? `This is only part of the list: ${name} sent ${rows(sent)}, and that isn't all it has.`
    : `This is only part of the list: ${name} has ${rows(completeness.total)} and sent ${sent.toLocaleString("en-US")}.`;
}

/** What to add to a finished reply, or nothing. A list that only may be partial
 *  matters when the reply counts something. */
export function partialListLine(reply: string, doubts: readonly AppDoubt[]): string {
  if (!reply.trim()) return "";
  const matters = doubts.filter(
    ({ about }) => typeof about === "string" || about.completeness.state === "partial" || COUNTS.test(reply),
  );
  const lines = new Set(matters.map(line));
  return lines.size > 0 ? `\n\n${[...lines].join(" ")}` : "";
}
