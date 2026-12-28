import { v } from "convex/values";

import { cutsWord, mergeText } from "./textMerge";

/**
 * Shared find/replace machinery for whirl's editable artifacts (documents and
 * HTML pages). Each edit replaces one exact, unique snippet with another; the
 * model is handed the artifact's CURRENT text in its prompt, so it can copy
 * anchors verbatim. The tolerant fallback below absorbs the substitutions models
 * reliably make when "copying" text (smart quotes, dashes, collapsed
 * whitespace), but only ever resolves a match when it's unambiguous. A match
 * inside a longer word or number is none: "Milk: 6" isn't in "Milk: 60".
 */

/** A single targeted edit: replace one exact, unique snippet with another. */
export const findReplaceEditValidator = v.object({
  find: v.string(),
  replace: v.string(),
});

export type FindReplaceEdit = { find: string; replace: string };

type Span = { start: number; end: number };

/**
 * Where `needle` is in `haystack`, counting OVERLAPPING occurrences (advance by
 * one, not by the needle length). `locateMatch`'s uniqueness check leans on
 * this: "aa" occurs twice in "aaa", so a self-overlapping anchor reads as
 * ambiguous instead of being applied blind to the first hit.
 */
function exactSpans(haystack: string, needle: string): Span[] {
  const spans: Span[] = [];
  if (!needle) return spans;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    spans.push({ start: at, end: at + needle.length });
  }
  return spans;
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Per-character pattern that tolerates the substitutions models reliably make
// when they "copy" text: any quote for any quote, any dash for any dash. Other
// characters match literally.
export function charPattern(ch: string): string {
  if (/['‘’`]/.test(ch)) return "['‘’`]";
  if (/["“”]/.test(ch)) return '["“”]';
  if (/[-–—]/.test(ch)) return "[-–—]";
  return escapeRegExp(ch);
}

export type Match = Span & {
  count: number;
  /** It's there, but only inside a longer word or number. */
  isInsideWord: boolean;
};

/**
 * Locate `find` in `content`. Tries an exact match first, then falls back to a
 * tolerant match — whitespace runs collapse to `\s+`, and quotes/dashes match
 * their typographic variants — because models rarely reproduce indentation,
 * smart quotes, or em-dashes byte-for-byte even when copying from the artifact
 * we showed them. Either only counts when it resolves to exactly ONE span, so a
 * loose anchor can never silently edit the wrong place.
 */
export function locateMatch(content: string, find: string): Match {
  const exact = exactSpans(content, find);
  const spans = exact.length > 0 ? exact : tolerantSpans(content, find);
  const whole = spans.filter(({ start, end }) => !cutsWord(content, start) && !cutsWord(content, end));
  const [only] = whole.length === 1 ? whole : [{ start: -1, end: -1 }];
  return { ...only, count: whole.length, isInsideWord: whole.length === 0 && spans.length > 0 };
}

function tolerantSpans(content: string, find: string): Span[] {
  const tokens = find
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => Array.from(token).map(charPattern).join(""));
  if (tokens.length === 0) return [];
  return [...content.matchAll(new RegExp(tokens.join("\\s+"), "g"))].map(({ index, 0: found }) => ({
    start: index,
    end: index + found.length,
  }));
}

export type ApplyEditsOutcome = {
  ok: boolean;
  applied: number;
  failed: { find: string; reason: string }[];
  content: string;
};

const INSIDE_WORD = "only found inside a longer word or number; copy the whole word or number";
const RUNS_TOGETHER = "the new text would run into the word or number next to it; include that in the edit";
const CHANGED_SINCE =
  "the person has changed the same words since, so nothing in this call was changed; make the edits to the current text if they still fit";

/**
 * Apply a list of find/replace edits to `content` in order, returning the
 * resulting text plus a per-edit failure report. An ambiguous (>1) or missing
 * (0) anchor is skipped and reported so the model can re-anchor on a retry; an
 * empty `replace` deletes the matched snippet.
 */
export function applyFindReplaceEdits(
  content: string,
  edits: FindReplaceEdit[],
  /** Tidies the new text, given the text it goes in after. */
  tidy: (before: string, replace: string) => string = (_, replace) => replace,
): ApplyEditsOutcome {
  let next = content;
  let applied = 0;
  const failed: { find: string; reason: string }[] = [];

  for (const { find, replace } of edits) {
    const match = locateMatch(next, find);
    if (match.isInsideWord) {
      failed.push({ find, reason: INSIDE_WORD });
      continue;
    }
    if (match.count === 0) {
      failed.push({ find, reason: "not found in the current text" });
      continue;
    }
    if (match.count > 1) {
      failed.push({
        find,
        reason: `found ${match.count} times; add surrounding context so it's unique`,
      });
      continue;
    }
    const before = next.slice(0, match.start);
    const start = before + tidy(before, replace);
    const edited = start + next.slice(match.end);
    if (cutsWord(edited, before.length) || cutsWord(edited, start.length)) {
      failed.push({ find, reason: RUNS_TOGETHER });
      continue;
    }
    next = edited;
    applied += 1;
  }

  return { ok: failed.length === 0, applied, failed, content: next };
}

/**
 * The same for a text someone else may have changed since the model saw it.
 * The edits are made to `shown`, the text the model wrote them for, and put
 * together with what `current` has now. If both changed the same words, none
 * of the edits are made. `shown` in the answer is the text the model knows
 * next: with a failure it's handed the current one.
 */
export function applyEditsSince(
  { shown, current, isCode }: { shown: string; current: string; isCode: boolean },
  edits: FindReplaceEdit[],
  tidy?: (before: string, replace: string) => string,
): ApplyEditsOutcome & { shown: string } {
  const meant = applyFindReplaceEdits(shown, edits, tidy);
  const merged = mergeText({ base: shown, mine: current, theirs: meant.content }, { isCode });
  if (merged.bothKept) {
    const failed = edits.map(({ find }) => ({ find, reason: CHANGED_SINCE }));
    return { ok: false, applied: 0, failed, content: current, shown: current };
  }
  return { ...meant, content: merged.text, shown: meant.ok ? meant.content : merged.text };
}
