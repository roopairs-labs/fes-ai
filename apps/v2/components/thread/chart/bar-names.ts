import { wrapText } from "@/lib/wrap-text";

/* Where the names under a bar chart go, so that every bar has one.

   They lie flat under their bar, on as many lines as they need, while each
   word fits. When one doesn't they lean, and when leaning names would run
   into each other or off the card they stand upright. None is cut short.
   Only when bars are thinner than a line of text do some go without. */

/** A line of axis text and the air around it. */
export const NAME_LINE = 12;
/** Air beside a name. */
const GAP = 4;
const MAX_FLAT_LINES = 5;
/** Where an upright name starts a second line, if its bar has room for one. */
const UPRIGHT_ROOM = 100;

export type BarNames = {
  angle: 0 | -45 | -90;
  /** Each name's lines, in the order of the bars. */
  lines: string[][];
  /** How far below the bars they reach. */
  depth: number;
};

/** 1 when every bar is named, 2 when every other one is: only bars thinner than
 *  a line of text leave some out. Ask with the width the bars really have, as
 *  the one the names are laid out with errs on the narrow side. */
export const namedEvery = (band: number) => Math.max(1, Math.ceil(NAME_LINE / band));

/** How far a leaning name moves down so its first line stays clear of the bars. */
export const leaningDrop = (lines: number) => (((lines - 1) * NAME_LINE) / 2) * Math.SQRT1_2;

/** How much taller than a chart with one line of names this one is. */
export const extraDepth = (names: BarNames | null) => (names ? Math.ceil(names.depth) - NAME_LINE : 0);

export function layoutBarNames(
  names: string[],
  /** `band` is a bar's share of the width; `left` is the room beside the first one. */
  { band, left }: { band: number; left: number },
  widthOf: (text: string) => number,
): BarNames {
  const wrap = (room: number) => names.map((name) => wrapText(name, room, widthOf));
  const most = (lines: string[][]) => Math.max(...lines.map((name) => name.length));
  const widest = (lines: string[][]) => Math.max(...lines.flat().map(widthOf));
  const widestWord = widest(names.map((name) => name.trim().split(/\s+/)));

  if (widestWord <= band - GAP) {
    const lines = wrap(band - GAP);
    if (most(lines) <= MAX_FLAT_LINES)
      return { angle: 0, lines, depth: most(lines) * NAME_LINE };
  }

  /* A leaning name can be as thick as its bar's share, and the thicker it is
     the sooner its corner meets the edge of the card. */
  for (let thick = NAME_LINE; thick <= band * Math.SQRT1_2; thick += NAME_LINE) {
    const room = (left + band / 2) * Math.SQRT2 - (thick + GAP) / 2;
    if (widestWord > room) break;
    const lines = wrap(room);
    if (most(lines) * NAME_LINE <= thick)
      return { angle: -45, lines, depth: (widest(lines) + NAME_LINE / 2) * Math.SQRT1_2 + 2 * leaningDrop(thick / NAME_LINE) };
  }

  const across = Math.max(1, Math.floor(band / NAME_LINE));
  let room = Math.max(UPRIGHT_ROOM, widestWord);
  while (most(wrap(room)) > across) room += NAME_LINE;
  const lines = wrap(room);
  return { angle: -90, lines, depth: widest(lines) };
}
