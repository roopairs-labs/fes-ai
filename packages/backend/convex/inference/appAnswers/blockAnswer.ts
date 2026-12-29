import { type AnswerBlock, type BlockAnswer, parseAnswerBlock, readAnswerBlock } from "../../connectedApps/answerBlock";
import { connectedAppFor } from "../../connectedApps/config";
import { isRecord } from "./shape";

/* An answer with its record in a marked block (connectedApps/answerBlock.ts).
   What the app says about a list, such as how long it is, stands above the
   block, so the two are read together. */

function blockSettingFor(url: string): AnswerBlock | null {
  const answerBlock = connectedAppFor(url)?.answerBlock;
  if (answerBlock === undefined) return null;
  const block = parseAnswerBlock(answerBlock);
  if (!block) console.warn("[connected apps] an answerBlock can't be read, so it is ignored");
  return block;
}

/** The first line, when it is a JSON object, and the lines after it. */
function statusOf(text: string): { status: Record<string, unknown>; said: string } {
  const [first = "", ...rest] = text.split("\n");
  if (first.trimStart().startsWith("{")) {
    try {
      const status: unknown = JSON.parse(first);
      if (isRecord(status)) return { status, said: rest.join("\n").trim() };
    } catch {
      // A sentence that happens to open with a bracket.
    }
  }
  return { status: {}, said: text };
}

/** What the block of this app's answer holds, or undefined when there is none to
 *  expect: the app has no such setting, or the setting names this tool as one
 *  that answers without. An app that says no has no record to put in one. */
export function blockIn(url: string, tool: string, texts: readonly string[]): BlockAnswer | undefined {
  const setting = blockSettingFor(url);
  if (!setting) return undefined;
  const block = readAnswerBlock(texts, setting);
  if (block.ok) return block;
  const isExpected = !setting.toolsWithout?.includes(tool) && !texts.some((text) => statusOf(text).status.ok === false);
  if (block.why === "missing" && !isExpected) return undefined;
  console.warn(`[connected apps] an answer couldn't be read: its block is ${block.why}`);
  return block;
}

/** A count of rows the app left out, under whatever name. */
const LEFT_OUT = /(?:cut|omitted|dropped|left_?out)$/i;

/** The record or list, with what the app says about it around it, in names that
 *  completeness.ts knows. */
export function aroundBlock({ json, before, after }: BlockAnswer & { ok: true }): { json: unknown; said: string[] } {
  const { status, said } = statusOf(before);
  const signs: Record<string, unknown> = {};
  if (Array.isArray(json)) {
    const { total } = status;
    if (Number.isSafeInteger(total)) signs.total_count = total;
    const goesOn = Object.entries(status).some(
      ([key, value]) =>
        (/^next/i.test(key) && isRecord(value) && Object.keys(value).length > 0) ||
        (LEFT_OUT.test(key) && typeof value === "number" && value > 0),
    );
    if (goesOn) signs.has_more = true;
  }
  const name = "data" in status ? "record" : "data";
  return { json: { ...status, ...signs, [name]: json }, said: [said, after].filter(Boolean) };
}

/** Whether the app says that it shortened this answer. Only its own flag counts:
 *  the words around it are different each time. */
export const saysShortened = ({ before }: BlockAnswer & { ok: true }): boolean => statusOf(before).status.shortened === true;

/** How an app ends a list it cut short: "\u2026400 total" or "\u202612 more" after the
 *  last row. */
const END = /^(?:\u2026|\.\.\.)\s*([\d,]+) (total|more)$/;

/** What the end of a list says about it, or null when it says nothing. `missing`
 *  is null when the app doesn't say how long the whole list is: its "more" can
 *  leave out rows that were cut before. `isRow` is for a list of plain texts,
 *  where the last one may be a real one that only reads like this. */
export function endOf(list: readonly unknown[]): { missing: number | null; isRow: boolean } | null {
  const last = list.at(-1);
  const [, amount, word] = (typeof last === "string" && END.exec(last)) || [];
  if (!amount) return null;
  const rows = list.slice(0, -1);
  if (word === "more") return { missing: null, isRow: rows.length === 0 || !rows.every(isRecord) };
  return { missing: Math.max(0, Number(amount.replaceAll(",", "")) - rows.length), isRow: false };
}
