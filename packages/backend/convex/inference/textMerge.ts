/**
 * Puts two changes to one text together. A person types in a document while
 * FES AI, or their own second tab, changes it too, and neither may cost the
 * other anything. The server runs this on every save that was made to an older
 * copy, and the open editor runs it when a newer copy comes in.
 */

/** Tokens `from` up to `to` of the old text became `put`. */
export type Change = { from: number; to: number; put: string[] };

export type Merged = {
  text: string;
  /** Both sides changed the same words, so both versions are in `text`. */
  bothKept: boolean;
};

/** Looking for the smallest difference takes time that grows with its square.
 *  After this many steps the best way so far is taken, and it goes on from there. */
const STEPS = 250;
/** After this many times, the rest is one big change. */
const MOST_ROUNDS = 80;

/** What turns `before` into `after` (Myers' algorithm). */
export function changesBetween(before: string[], after: string[]): Change[] {
  let start = 0;
  let end = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start += 1;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const [oldEnd, newEnd] = [before.length - end, after.length - end];

  const changes: Change[] = [];
  const add = (from: number, to: number, put: string[]) => {
    const last = changes[changes.length - 1];
    if (last?.to === from) {
      last.to = to;
      for (const token of put) last.put.push(token);
    } else {
      changes.push({ from, to, put });
    }
  };

  let [x, y] = [start, start];
  for (let round = 0; x < oldEnd && y < newEnd && round < MOST_ROUNDS; round += 1) {
    for (const [fromX, fromY, toX, toY] of findPath(before, after, { x, y, oldEnd, newEnd })) {
      add(fromX, toX, after.slice(fromY, toY));
      [x, y] = [toX, toY];
    }
    while (x < oldEnd && y < newEnd && before[x] === after[y]) [x, y] = [x + 1, y + 1];
  }
  if (x < oldEnd || y < newEnd) add(x, oldEnd, after.slice(y, newEnd));
  return changes;
}

type Area = { x: number; y: number; oldEnd: number; newEnd: number };
/** One token taken out or put in, as where it starts and ends in both texts. */
type Step = [fromX: number, fromY: number, toX: number, toY: number];

/** The steps to the end of the area, or as far as `STEPS` of them get. */
function findPath(before: string[], after: string[], { x: startX, y: startY, oldEnd, newEnd }: Area): Step[] {
  const [oldSize, newSize] = [oldEnd - startX, newEnd - startY];
  /* reached[k] is how far into the old text the best path on diagonal k gets
     (k is that minus how far it is into the new text). Every round is kept, to
     walk the winning path back. */
  const rounds: Int32Array[] = [];
  let best = { k: 0, far: -1 };
  let isDone = false;
  for (let d = 0; d <= STEPS && !isDone; d += 1) {
    const last = rounds[d - 1];
    const reached = new Int32Array(2 * d + 1);
    best = { k: 0, far: -1 };
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? 0 : isPutIn(last, d, k) ? last[d + k] : last[d + k - 2] + 1;
      while (x < oldSize && x - k < newSize && before[startX + x] === after[startY + x - k]) x += 1;
      reached[d + k] = x;
      if (x > oldSize || x - k > newSize) continue;
      if (2 * x - k > best.far) best = { k, far: 2 * x - k };
      if (x === oldSize && x - k === newSize) {
        isDone = true;
        break;
      }
    }
    rounds.push(reached);
  }

  const steps: Step[] = [];
  let { k } = best;
  for (let d = rounds.length - 1; d > 0; d -= 1) {
    const last = rounds[d - 1];
    const isIn = isPutIn(last, d, k);
    const x = isIn ? last[d + k] : last[d + k - 2];
    const y = x - (isIn ? k + 1 : k - 1);
    steps.push([startX + x, startY + y, startX + x + (isIn ? 0 : 1), startY + y + (isIn ? 1 : 0)]);
    k = isIn ? k + 1 : k - 1;
  }
  return steps.reverse();
}

/** Whether step `d` gets to diagonal `k` by putting a token in, not by taking
 *  one out. `last` is the round before it, which has k + 1 at `d + k` and
 *  k - 1 at `d + k - 2`. */
function isPutIn(last: Int32Array, d: number, k: number): boolean {
  return k === -d || (k !== d && last[d + k - 2] < last[d + k]);
}

const LETTER = "[\\p{L}\\p{N}\\p{M}_]";
const BETWEEN_DIGITS = [
  "[.,:/](?=\\p{N})",
  "[-‐‑–−×xX/]\\.(?=\\p{N})",
  `[^\\S\\n](?=\\p{N}+/\\p{N}|\\p{N}{3}(?!${LETTER}))`,
  '["″]?[^\\S\\n]?[xX×][^\\S\\n]?(?=\\p{N})',
].join("|");
/** One word or one number, with its sign and whatever holds its parts together:
 *  "6.5", "-4", "1,200", "10:30", "1 1/2", "15%", "WR55X-10943", "don't", a
 *  size, "16×25" or "16 x 25 x 1", and "(555) 123-4567". Two changes to parts
 *  of one would make a word or number that nobody wrote. */
const WHOLE_WORD =
  `\\(\\p{N}{3}\\)[^\\S\\n]?\\p{N}{3}[-‐‑–−. ]\\p{N}{4}(?!\\S?${LETTER}|%)|` +
  `(?:[-−+]?\\.?(?=\\p{N}))?${LETTER}` +
  `(?:${LETTER}|[-‐‑–−'’](?=${LETTER})|\\\\(?=_)|(?<=\\p{N})(?:${BETWEEN_DIGITS}))*` +
  `(?:(?<=\\p{N})%(?!${LETTER}))?`;
/** An address is one word too: half of one and half of another leads nowhere. */
const ADDRESS = `https?://[^\\s<>"'()[\\]|]+|[\\p{L}\\p{N}._+-]{1,64}@[\\p{L}\\p{N}.-]+`;

const TOKENS = new RegExp(`\\n|[^\\S\\n]+|${ADDRESS}|${WHOLE_WORD}|[^]`, "gu");
const WHOLE_WORDS = new RegExp(WHOLE_WORD, "gu");
const INSIDE_WORD = new RegExp(`^${LETTER}{2}$`, "u");

/** Words, runs of spaces, line breaks, and every other character by itself. */
export function wordsOf(text: string): string[] {
  return text.match(TOKENS) ?? [];
}

/** Far enough to see the whole of any word or number a person writes. */
const NEARBY = 100;

/** Whether `at` is in the middle of a word or number, such as "6|0" or "6|.5". */
export function cutsWord(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false;
  if (INSIDE_WORD.test(text.slice(at - 1, at + 1))) return true;
  const from = Math.max(0, at - NEARBY);
  for (const { index, 0: word } of text.slice(from, at + NEARBY).matchAll(WHOLE_WORDS)) {
    if (from + index >= at) return false;
    if (from + index + word.length > at) return true;
  }
  return false;
}

/** The same for lines. An empty line only counts as the same one after the
 *  same words. There are so many of them that lines far apart would pair up. */
function lineChanges(before: string[], after: string[]): Change[] {
  const known = (lines: string[]) => {
    let words = "";
    return lines.map((line) => {
      if (!line.trim()) return `\n${words}`;
      words = line;
      return line;
    });
  };
  let shift = 0;
  return changesBetween(known(before), known(after)).map(({ from, to, put }) => {
    const start = from + shift;
    shift += put.length - (to - from);
    return { from, to, put: after.slice(start, start + put.length) };
  });
}

/** The same for words. Where a line got new ones below it, the shortest way
 *  there is often to put "pounds.\n\nTea: 2" before its last ".", so that the
 *  end of the line is now the end of another. This keeps lines whole. */
function wordChanges(before: string[], after: string[]): Change[] {
  const changes = changesBetween(before, after);
  return changes.flatMap((change, index) => {
    const { from, to, put } = change;
    const breaks = put.indexOf("\n");
    if (breaks < 0) return [change];
    const found = before.indexOf("\n", to);
    const end = found < 0 ? before.length : found;
    const rest = before.slice(to, end);
    const isWhole = rest.length === 0 || end >= (changes[index + 1]?.from ?? Infinity);
    if (isWhole || rest.length > breaks || !same(put.slice(breaks - rest.length, breaks), rest)) return [change];
    const inLine = { from, to, put: put.slice(0, breaks - rest.length) };
    const below = { from: end, to: end, put: [...put.slice(breaks), ...rest] };
    return from === to && inLine.put.length === 0 ? [below] : [inLine, below];
  });
}

/** Changes from both sides that touch the same tokens, or one by itself. */
type Group = { from: number; to: number; mine: Change[]; theirs: Change[] };

function groupsOf(mine: Change[], theirs: Change[]): Group[] {
  const all = [
    ...theirs.map((change) => ({ change, side: "theirs" as const })),
    ...mine.map((change) => ({ change, side: "mine" as const })),
  ].sort((one, other) => one.change.from - other.change.from || one.change.to - other.change.to);

  const groups: Group[] = [];
  for (const { change, side } of all) {
    const last = groups[groups.length - 1];
    if (last && change.from < last.to && last.from < change.to) {
      last.to = Math.max(last.to, change.to);
      last[side].push(change);
    } else {
      groups.push({ from: change.from, to: change.to, mine: [], theirs: [], [side]: [change] });
    }
  }
  return groups;
}

function applied(base: string[], { from, to }: Group, changes: Change[]): string[] {
  const pieces: string[][] = [];
  let at = from;
  for (const change of changes) {
    pieces.push(base.slice(at, change.from), change.put);
    at = change.to;
  }
  pieces.push(base.slice(at, to));
  return pieces.flat();
}

/** Goes over `base` once and puts both sides' changes in. `overlap` answers
 *  for the places where they changed the same tokens, and `join` for those
 *  where one side added something right where the other's change ends. */
function combine(
  base: string[],
  groups: Group[],
  overlap: (group: Group, old: string[], mine: string[], theirs: string[]) => string[],
  join: (first: string[], second: string[]) => string[],
): string[] {
  const pieces: string[][] = [];
  let at = 0;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    pieces.push(base.slice(at, group.from));
    at = group.to;
    const mine = applied(base, group, group.mine);
    const theirs = applied(base, group, group.theirs);
    if (group.mine.length > 0 && group.theirs.length > 0) {
      pieces.push(same(mine, theirs) ? mine : overlap(group, base.slice(group.from, group.to), mine, theirs));
      continue;
    }
    const put = group.mine.length > 0 ? mine : theirs;
    const next = groups[index + 1];
    if (next?.from !== group.to || next.to !== group.to) {
      pieces.push(put);
      continue;
    }
    const added = (next.mine[0] ?? next.theirs[0]).put;
    pieces.push(group.from === group.to && same(put, added) ? put : join(put, added));
    index += 1;
  }
  pieces.push(base.slice(at));
  return pieces.flat();
}

const same = (one: string[], other: string[]) =>
  one.length === other.length && one.every((token, index) => token === other[index]);

const changesOf = ({ mine, theirs }: Group) => [...mine, ...theirs];
const isOnlyRemoval = (group: Group) => changesOf(group).every(({ put }) => put.length === 0);

/** The tokens neither side took out. */
function leftOf(group: Group, old: string[]): string[] {
  const isTaken = new Uint8Array(old.length);
  for (const { from, to } of changesOf(group)) isTaken.fill(1, from - group.from, to - group.from);
  return old.filter((_, index) => !isTaken[index]);
}

/** A new paragraph goes after a line that carries the old one on. */
function joinLines(first: string[], second: string[]): string[] {
  return first[0] === "" && second[0] !== "" ? [...second, ...first] : [...first, ...second];
}

/** Words that carry a paragraph on stay in it, even if the other side also
 *  began a new one there. */
function joinWords(first: string[], second: string[]): string[] {
  const lineEnd = first.indexOf("\n");
  const isInLine = lineEnd >= 0 && first[first.length - 1] !== "\n" && second[0] !== "\n";
  return isInLine ? [...first.slice(0, lineEnd), ...second, ...first.slice(lineEnd)] : [...first, ...second];
}

const WORD = new RegExp(`^${LETTER}`, "u");
const HAS_LETTER = new RegExp(LETTER, "u");

/** In one text two words never touch. When both sides' changes made them, the
 *  space between them was lost. */
const spaced = (words: string[]) =>
  words.map((word, index) => (index > 0 && WORD.test(word) && WORD.test(words[index - 1]) ? ` ${word}` : word));

/** A lost space is no reason to keep a line twice. */
const withoutSpaces = (words: string[]) => words.filter((word) => word === "\n" || word.trim());

/** What two changes to the same words come to, or null if both can't be had. */
function mergeOverlap(old: string[], mine: string[], theirs: string[]): string[] | null {
  const words = withoutSpaces(old);
  if (same(withoutSpaces(mine), words)) return theirs;
  if (same(withoutSpaces(theirs), words)) return mine;
  return words.length === 0 ? joinWords(theirs, mine) : null;
}

/** Widens each clash to whole lines, and makes one of clashes in lines that
 *  follow each other, so that both versions of a table stay in one piece. */
function wholeLines(words: string[], groups: Group[], isClash: (group: Group) => boolean) {
  const lineStart = (index: number) => (index === 0 ? 0 : words.lastIndexOf("\n", index - 1) + 1);
  const lineEnd = (index: number) => {
    const end = words.indexOf("\n", index);
    return end < 0 ? words.length : end;
  };
  /** Adds the next group to a clash. */
  const extend = (clash: Group, next: Group) => {
    clash.from = lineStart(Math.min(clash.from, next.from));
    clash.to = lineEnd(Math.max(clash.to, next.to));
    for (const change of next.mine) clash.mine.push(change);
    for (const change of next.theirs) clash.theirs.push(change);
    return clash;
  };
  /* Whatever else changed in the lines of a clash belongs to one version or
     the other. What only adds lines before or after them doesn't. */
  const isBefore = (group: Group, clash: Group) =>
    group.to < clash.from ||
    (group.to === clash.from && (group.from < group.to || changesOf(group)[0].put.at(-1) === "\n"));
  const isAfter = (group: Group, clash: Group) =>
    group.from > clash.to ||
    (group.from === clash.to && (group.from < group.to || changesOf(group)[0].put[0] === "\n"));

  const clashes = new Set<Group>();
  const out: Group[] = [];
  let index = 0;
  while (index < groups.length) {
    let group = groups[index];
    index += 1;
    if (!isClash(group)) {
      out.push(group);
      continue;
    }
    group.from = lineStart(group.from);
    group.to = lineEnd(group.to);
    for (let last = out.at(-1); last; last = out.at(-1)) {
      const isNextLine = clashes.has(last) && last.to + 1 >= group.from;
      if (!isNextLine && isBefore(last, group)) break;
      clashes.delete(last);
      out.pop();
      group = extend(last, group);
    }
    for (; index < groups.length && !isAfter(groups[index], group); index += 1) extend(group, groups[index]);
    clashes.add(group);
    out.push(group);
  }
  return { groups: out, clashes };
}

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_OR_ROW = /^\s*([-*+]\s|\d+[.)]\s|\|)/;

/** A backslash at the end of a line is a line break, if a line follows it.
 *  Two of them are one that someone wrote. */
const LINE_BREAK = /(?<!\\)(?:\\\\)*\\$/;
const STRAY_BREAK = /(?<=(?<!\\)(?:\\\\)*)\\(?=\n[^\S\n]*(?:\n|$)|$)/g;

/** Takes away the line breaks that lost the line below them in a merge. */
function withoutStrayBreaks(text: string, ...written: string[]): string {
  return written.some((side) => side.search(STRAY_BREAK) >= 0) ? text : text.replace(STRAY_BREAK, "");
}

/** Two versions of the same lines. An empty line goes between them, unless
 *  they're items of one list, rows of one table or lines of one paragraph:
 *  without it Markdown reads two paragraphs as one. */
function bothVersions(first: string, second: string, isCode: boolean): string {
  if (!first.trim()) return second;
  if (!second.trim()) return first;
  const lines = first.split("\n");
  const isTable = lines.some((line) => line.includes("|") && TABLE_RULE.test(line));
  const last = lines[lines.length - 1];
  const goesOn = LINE_BREAK.test(last) || (!isTable && LIST_OR_ROW.test(last) && LIST_OR_ROW.test(second));
  return `${first}${isCode || goesOn ? "\n" : "\n\n"}${second}`;
}

type Options = { isCode?: boolean; keep?: "both" | "theirs" };

function mergeWords(base: string, mine: string, theirs: string, { isCode = false, keep = "both" }: Options): Merged {
  const words = wordsOf(base);
  const isClash = (group: Group) => {
    if (group.mine.length === 0 || group.theirs.length === 0 || isOnlyRemoval(group)) return false;
    const [my, their] = [applied(words, group, group.mine), applied(words, group, group.theirs)];
    return !same(my, their) && mergeOverlap(words.slice(group.from, group.to), my, their) === null;
  };
  const { groups, clashes } = wholeLines(
    words,
    groupsOf(wordChanges(words, wordsOf(mine)), wordChanges(words, wordsOf(theirs))),
    isClash,
  );
  const merged = combine(
    words,
    groups,
    (group, old, my, their) => {
      if (isOnlyRemoval(group)) return leftOf(group, old);
      if (!clashes.has(group)) return mergeOverlap(old, my, their) ?? their;
      return keep === "theirs" ? their : [bothVersions(their.join(""), my.join(""), isCode)];
    },
    joinWords,
  );
  const text = spaced(merged).join("");
  if (isMadeOf(text, mine, theirs)) return { text, bothKept: keep === "both" && clashes.size > 0 };
  return keep === "theirs"
    ? { text: theirs, bothKept: false }
    : { text: bothVersions(theirs, mine, isCode), bothKept: true };
}

/** Whether one of the two sides wrote every word in the text. Changes right
 *  next to each other can run together: "6" with ".5" after it is "6.5". */
function isMadeOf(text: string, mine: string, theirs: string): boolean {
  const written = new Set([...wordsOf(mine), ...wordsOf(theirs)]);
  return wordsOf(text).every((word) => written.has(word) || !HAS_LETTER.test(word));
}

/**
 * `mine` and `theirs` were both made from `base`. The result has both changes.
 * Where they changed the same words, it has both versions of those lines,
 * theirs first, or with `keep: "theirs"` only theirs.
 */
export function mergeText(
  { base, mine, theirs }: { base: string; mine: string; theirs: string },
  options: Options = {},
): Merged {
  if (mine === theirs || theirs === base) return { text: mine, bothKept: false };
  if (mine === base) return { text: theirs, bothKept: false };

  let bothKept = false;
  const lines = base.split("\n");
  const merged = combine(
    lines,
    groupsOf(lineChanges(lines, mine.split("\n")), lineChanges(lines, theirs.split("\n"))),
    (group, old, my, their) => {
      if (isOnlyRemoval(group)) return leftOf(group, old);
      const words = mergeWords(old.join("\n"), my.join("\n"), their.join("\n"), options);
      bothKept ||= words.bothKept;
      return words.text === "" ? [] : words.text.split("\n");
    },
    joinLines,
  );
  const text = merged.join("\n");
  return { text: options.isCode ? text : withoutStrayBreaks(text, mine, theirs), bothKept };
}
