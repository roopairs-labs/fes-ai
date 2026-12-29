import type { Doubt } from "./notes";

/* The last word on a list that isn't all there. The model is told to say so, and
   FES AI says it too, from what the app sent. Nobody checks whether the model
   already did: words can't settle that, and saying it twice does no harm. */

/** What a reply may have to say about one app's answer. */
export type AppDoubt = { app: string; about: Doubt | "broken" };

/** A number, or a word that stands for one. */
const COUNTS =
  /\d|\b(?:all|every|each|any|no|none|nothing|only|total|most|both|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|hundreds?|thousands?)\b/i;

const rows = (count: number) => (count === 1 ? "1 row" : `${count.toLocaleString("en-US")} rows`);
/** The name someone gave their app, as words and nothing else. */
const plainName = (app: string) => app.replace(/[^\p{L}\p{N} .,&'-]+/gu, " ").trim() || "The app";

function line({ app, about }: AppDoubt): string {
  const name = plainName(app);
  if (about === "broken") return `${name}'s answer broke off, so part of it may be missing.`;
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
    ({ about }) => about === "broken" || about.completeness.state === "partial" || COUNTS.test(reply),
  );
  const lines = new Set(matters.map(line));
  return lines.size > 0 ? `\n\n${[...lines].join(" ")}` : "";
}
