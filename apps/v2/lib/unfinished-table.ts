/* Markdown takes "| Check | How often |" for a table only once the dashes under
   it are complete. Until then it reads as loose text full of bars, so a reply
   that is still being written leaves those lines out. */

const ROW = /^ {0,3}\|/;
const DASHES_SO_FAR = /^[\s|:-]*$/;

const bars = (line: string) => line.split("|").length;

/** The part of a running reply to show: all of it, minus a table that isn't
 *  one yet. */
export function withoutUnfinishedTable(text: string): string {
  const lines = text.split("\n");
  const end = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  let start = end;
  while (start > 0 && ROW.test(lines[start - 1])) start -= 1;

  const [heading, dashes, ...rows] = lines.slice(start, end);
  if (heading === undefined || rows.length > 0) return text;
  if (dashes !== undefined && (!DASHES_SO_FAR.test(dashes) || bars(dashes) === bars(heading))) return text;
  return lines.slice(0, start).join("\n");
}
