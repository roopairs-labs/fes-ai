import type { Doubt } from "./notes";

/* The last word on a list that isn't all there. The model is told to say so. A
   number that leaves it out reads like the full one, so then FES AI adds a line
   of its own. It only ever adds: what the model wrote stays as it is. */

/** What a reply may have to say about one app's answer. */
export type AppDoubt = { app: string; about: Doubt | "broken" };

/** Words that say it already. Narrow on purpose: "a partial shipment" and
 *  "3 orders are not complete" say nothing about the list, and one sentence too
 *  many does less harm than none. */
const SAYS_SO = [
  /\bpartial (?:list|count|total|sum|results?|data|answer|picture|view)\b/i,
  /\b(?:list|count|total|sum|results?|data|answer) (?:is|are|was|were) (?:only )?(?:partial|incomplete|cut off)\b/i,
  /\b(?:incomplete|first part of the|part of the|part of its|part of a longer|part of your) (?:full |whole |complete )?(?:list|data|results?|records)\b/i,
  /\b(?:not|isn't|aren't|wasn't) (?:all of (?:them|it|the)|the (?:full|whole|complete|entire)|a (?:full|complete)|everything)\b/i,
  /\b(?:there|it|they) (?:may|might|could) (?:well )?(?:be|have) (?:\w+ )?more\b/i,
  /\bonly (?:sent|shows?|returned|gave|includes?|covers?) (?:me )?(?:the first|part|some|one page)\b/i,
];

const saysSo = (reply: string) => SAYS_SO.some((words) => words.test(reply.replaceAll("’", "'")));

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
  if (!reply.trim() || saysSo(reply)) return "";
  const matters = doubts.filter(
    ({ about }) => about === "broken" || about.completeness.state === "partial" || /\d/.test(reply),
  );
  const lines = new Set(matters.map(line));
  return lines.size > 0 ? `\n\n${[...lines].join(" ")}` : "";
}
