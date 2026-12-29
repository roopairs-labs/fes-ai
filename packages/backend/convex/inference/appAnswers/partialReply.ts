import type { Doubt } from "./notes";

/* The last word on a list that isn't all there. The model is told to say so. A
   number that leaves it out reads like the full one, so then FES AI adds a line
   of its own. It only ever adds: what the model wrote stays as it is. */

/** What a reply may have to say about one app's answer. */
export type AppDoubt = { app: string; about: Doubt | "broken" };

/** Words that say it already, and only ones that name the list. "This isn't
 *  everything", "there may be more" and "a partial shipment" can be about
 *  anything, so they don't count. A line too many does less harm than none. */
const SAYS_SO = [
  /\bpartial (?:list|count|total)\b/i,
  /\b(?:this|the) (?:list|count|total) is (?:only )?(?:partial|incomplete|not complete|cut off)\b/i,
  /\b(?:only|just) (?:a )?(?:part|some|one page|the first page|the first part) of (?:the|its|your|this|a) (?:full |whole |complete |longer )?(?:list|rows|records)\b/i,
  /\b(?:not|isn't|wasn't) the (?:full|whole|complete|entire) list\b/i,
];

/** "100 of 320", with the numbers of this very list. */
function givesBoth(reply: string, { about }: AppDoubt): boolean {
  if (about === "broken" || about.completeness.state !== "partial" || about.completeness.total === undefined) return false;
  const [sent, total] = [about.sent, about.completeness.total].map(String);
  return new RegExp(`(?<![\\d.])${sent} of (?:the |its |all )?${total}(?!\\d|\\.\\d)`).test(reply.replace(/(\d),(?=\d{3})/g, "$1"));
}

const saysSo = (reply: string, doubt: AppDoubt) =>
  givesBoth(reply, doubt) || SAYS_SO.some((words) => words.test(reply.replaceAll("’", "'")));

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
 *  matters when the reply has a number in it. */
export function partialListLine(reply: string, doubts: readonly AppDoubt[]): string {
  if (!reply.trim()) return "";
  const matters = doubts.filter(
    ({ about }) => about === "broken" || about.completeness.state === "partial" || /\d/.test(reply),
  );
  const lines = [...new Set(matters.map(line))];
  // One mention could be about any of several lists.
  if (lines.length === 0 || (lines.length === 1 && saysSo(reply, matters[0]))) return "";
  return `\n\n${lines.join(" ")}`;
}
