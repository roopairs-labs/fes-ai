import type { Completeness } from "./completeness";
import type { DistinctRows } from "./query";

/* What FES AI itself says about an app's answer, under the block that holds it.
   Only our own words and numbers: names and values from the app stay inside. */

export const READ_APP_ANSWER_NAME = "read_app_answer";
/** Above the names of the lists, inside the app's block. */
export const LISTS_IN_ANSWER = "Lists in the whole answer:";
export const NO_CONTENT = "(the tool returned no content)";
/** In place of an answer whose marked block is missing, broken or not closed. */
export const UNREAD = "(FES AI couldn't read this answer)";
export const UNREAD_NOTE =
  "ANSWER NOT READ. The app answered, but its record wasn't where it should be, so FES AI left the answer out. Tell the user plainly that the app's answer couldn't be read. Never give a count, a total or a value from it, and don't guess what it said. If the call was meant to change something, it may have done so: don't run it again, and ask the user to check the app.";
export const NOT_WORKED_OUT = "Nothing was worked out.";

const amount = (count: number) => count.toLocaleString("en-US");
const rows = (count: number) => (count === 1 ? "1 row" : `${amount(count)} rows`);

const have = (count: number) => `${rows(count)} ${count === 1 ? "has" : "have"}`;

const KEPT = (answer: number) =>
  `FES AI kept everything the app sent as answer ${answer}, for this reply only. ${READ_APP_ANSWER_NAME} reads that copy and never calls the app again.`;

export const shortenedListNote = (answer: number) =>
  `FES AI shortened this answer to fit, so it isn't all the app sent. Don't count, add up or list from what you see here. ${KEPT(answer)} Use it for every count, total, filter, order and full list.`;

export const wholeListNote = (answer: number) =>
  `${KEPT(answer)} Use it for every count and total instead of working them out yourself.`;

export const cutTextNote = (answer: number, maxChars: number) =>
  `FES AI cut this answer at ${amount(maxChars)} characters, so it isn't all the app sent. ${KEPT(answer)} Read on with "text". ${NOT_A_LIST}`;

export const NOT_A_LIST =
  "It isn't a list that FES AI can count, so don't give a count or a total from it, or say plainly that it's only about the part you read.";

export const BROKEN_NOTE =
  "The app's answer isn't complete JSON, so part of it may be missing. Say so plainly in the reply, and never give a count or a total from it as the full one.";

/** What to say about rows the app still has. */
export function completenessNote(list: Completeness, sent: number, approved: boolean): string {
  if (list.state === "whole") return "Nothing in the answer says that the app has more rows than it sent.";
  if (list.state === "maybe") {
    return `The app sent exactly ${rows(sent)} and doesn't say whether that's all, so there may be more. Say so next to any count or total.`;
  }
  const known = list.total === undefined ? "" : `: it says it has ${amount(list.total)} and sent ${amount(sent)}`;
  const rest = approved
    ? "Don't make another call for the rest in this reply. You may offer to look up the rest, which needs the user's approval again."
    : "If the call only looked something up, you may ask the app for the next part. Never repeat a call that sends or changes something.";
  return `PARTIAL LIST. This is only part of what the app has${known}. Say so plainly in the reply, and never give a count, a total or "all" from it as the full one. ${rest}`;
}

/** A list in an answer that may not be all of it. */
export type Doubt = { index: number; sent: number; completeness: Completeness };

export const doubtNotes = (doubt: Doubt | undefined, approved: boolean): string[] =>
  doubt
    ? [
        ...(doubt.index > 0 ? [`This is about list ${doubt.index + 1} of the lists in the answer.`] : []),
        completenessNote(doubt.completeness, doubt.sent, approved),
      ]
    : [];

export type Oddities = Pick<DistinctRows, "copies" | "sameId"> & {
  unclear?: number;
  notAmounts?: number;
  empty?: number;
  mixedCurrencies?: "added" | "compared";
};

/** What else the reader of a count or a total has to know. */
export function oddityNotes({ copies, sameId, unclear = 0, notAmounts = 0, empty = 0, mixedCurrencies }: Oddities): string[] {
  return [
    copies > 0 && `The app sent ${rows(copies)} twice, on different pages. Each counts once.`,
    sameId > 0 &&
      `${have(sameId)} the id of an earlier row, and all are counted. Use uniqueBy to count each id once.`,
    unclear > 0 && `NOT COMPLETE. Left out, because they couldn't be compared: ${rows(unclear)}. Say so with the result.`,
    notAmounts > 0 &&
      `NOT COMPLETE. In no total, because this field isn't clearly an amount: ${rows(notAmounts)}. Say so with the total.`,
    empty > 0 && `${have(empty)} nothing in this field.`,
    mixedCurrencies === "added" && "There is more than one currency. Give each its own total, and never add them together.",
    mixedCurrencies === "compared" && "There is more than one currency, and the amounts were compared without converting them. Say so.",
  ].filter((note) => note !== false);
}
