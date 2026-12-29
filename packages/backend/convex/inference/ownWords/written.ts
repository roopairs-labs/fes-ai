import { createOwnWordsGuard } from "./guard";
import type { OwnWords } from "./match";

/* The same for what a model makes: a document, a file, a page, an app or a
   chart. The match is the reply's (match.ts), letter for letter. What the person
   typed or pasted, and what already stands in the chat's documents and pages,
   is theirs, so a copy of that stays. */

/** What the model reads when all it wrote was ours. Nothing is made then. */
export const WRITE_IT_AGAIN =
  "Nothing was made. All of the text was FES AI's own notes to you, which the user never sees. Write it in your own words.";

/** What is left of our JSON in a title after a model cut it short. */
const LEFTOVER = /^[.\u2026"}\]]+/;
const ESCAPE = /&(?:lt|gt|quot|apos|amp|nbsp|#\d{1,7}|#x[\da-f]{1,6});|\\(?:u[\da-f]{4}|x[\da-f]{2}|[^])/gi;
/** The start of one, at the end of what has been written so far. */
const HALF_ESCAPE = /(?:&[#\w]{0,8}|\\(?:u[\da-f]{0,3}|x[\da-f]?)?)$/i;
const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", nbsp: " ", n: "\n", r: "\n", t: "\t" };

const bare = (text: string) => text.replace(/\s+/g, "");

/** The character that `&lt;` or `\"` stands for. */
function unescaped(escape: string): string {
  const name = escape.startsWith("&") ? escape.slice(1, -1).toLowerCase() : escape.slice(1);
  const [, base, digits] = /^(#x|#|u|x)([\da-f]+)$/i.exec(name) ?? [];
  if (!digits) return NAMED[name] ?? name[0]!;
  const code = parseInt(digits, base === "#" ? 10 : 16);
  return code > 0 && code <= 0xffff ? String.fromCharCode(code) : " ";
}

/** A page's text as it reads, one character for each it stands for, and where
 *  each of them starts in the page. */
function asRead(page: string): { chars: string; places: number[] } {
  let chars = "";
  const places: number[] = [];
  const take = (text: string, from: number) => {
    for (let index = 0; index < text.length; index += 1) places.push(from + index);
    chars += text;
  };
  let from = 0;
  for (const { index, 0: escape } of page.matchAll(ESCAPE)) {
    take(page.slice(from, index), from);
    places.push(index);
    chars += unescaped(escape);
    from = index + escape.length;
  }
  take(page.slice(from), from);
  places.push(page.length);
  return { chars, places };
}

export function createWrittenWords(words: OwnWords) {
  const theirs: string[] = [];
  let read = 0;
  let persons = "";
  const isTheirs = (copy: string) => {
    if (read < theirs.length) {
      persons += `\n${theirs.slice(read).map(bare).join("\n")}`;
      read = theirs.length;
    }
    return persons.includes(bare(copy));
  };
  const ours: OwnWords = {
    ...words,
    find(text, at, where) {
      const found = words.find(text, at, where);
      return found && found !== "wait" && isTheirs(text.slice(at, found.end)) ? null : found;
    },
  };

  /** Takes only the copies out, and touches nothing around them. */
  const cut = (text: string, { last, places, isLabel }: { last: boolean; places?: number[]; isLabel?: boolean }, source = text) => {
    const place = (index: number) => places?.[index] ?? index;
    let kept = "";
    let from = 0;
    let at = 0;
    let following = false;
    while (at < text.length) {
      if (/\s/.test(text[at]!)) {
        at += 1;
        continue;
      }
      const found = ours.find(text, at, { before: text[at - 1] ?? "\n", following, last });
      if (found === "wait") break;
      following = found !== null;
      if (!found) {
        at += 1;
        continue;
      }
      kept += source.slice(place(from), place(at));
      at = found.end;
      if (isLabel && found.cutOff) at += LEFTOVER.exec(text.slice(at))?.[0].length ?? 0;
      from = at;
    }
    return kept + source.slice(place(from), place(at));
  };

  return {
    /** Text that is the person's, whatever is in it. */
    leave(texts: readonly string[]) {
      theirs.push(...texts);
    },
    /** A title, a name or a chart's label. */
    label(text: string, last = true): string {
      if (words.isEmpty()) return text;
      const left = cut(text, { last, isLabel: true });
      return left === text ? text : left.replace(/\s+/g, " ").trim();
    },
    /** Markdown. A failed call that was copied becomes one sentence here too. */
    document(text: string, last = true): string {
      if (words.isEmpty()) return text;
      const guard = createOwnWordsGuard(ours);
      const left = guard.push(text) + (last ? guard.end() : "");
      if (!last || !guard.hasCut() || !left.trim()) return left;
      // An edit's text can end where the next line starts.
      return left.trimEnd() + /\s*$/.exec(text)![0];
    },
    /** A file, which is read as it is written. */
    code(text: string, last = true): string {
      return words.isEmpty() ? text : cut(text, { last });
    },
    /** A page or an app. It has to write `<` as `&lt;` and can write `"` as
     *  `\"`, so it is also read the way a person will see it. */
    page(text: string, last = true): string {
      if (words.isEmpty()) return text;
      const left = cut(text, { last });
      if (!/[&\\]/.test(left)) return left;
      const whole = last ? left : left.replace(HALF_ESCAPE, "");
      const { chars, places } = asRead(whole);
      return cut(chars, { last, places }, whole);
    },
  };
}
export type WrittenWords = ReturnType<typeof createWrittenWords>;

type Input = Record<string, unknown>;
type Cut = (text: string) => string;

const each = (value: unknown, change: (item: unknown) => unknown) => (Array.isArray(value) ? value.map(change) : value);
const textIn = (value: unknown, change: Cut) => (typeof value === "string" ? change(value) : value);
/** The same input, with these fields changed. A field that isn't there stays away. */
const withFields = (input: unknown, changes: Record<string, (value: unknown) => unknown>): unknown =>
  typeof input === "object" && input !== null
    ? { ...input, ...Object.fromEntries(Object.entries(changes).flatMap(([key, change]) => (key in input ? [[key, change((input as Input)[key])]] : []))) }
    : input;

/** What our tools that make something are given, without our own words, or null
 *  when a body had nothing else in it. `isCode` says whether a document is a
 *  file. */
export function withoutOurWords(
  written: WrittenWords,
  tool: string,
  input: unknown,
  isCode: (id: unknown) => boolean,
): { input: unknown } | null {
  let isEmpty = false;
  const label = (value: unknown) => textIn(value, (text) => written.label(text));
  const body = (change: Cut) => (value: unknown) =>
    textIn(value, (text) => {
      const left = change(text);
      isEmpty ||= !left.trim() && text.trim() !== "";
      return left;
    });
  const edits = (change: Cut) => (value: unknown) => each(value, (edit) => withFields(edit, { replace: body(change) }));
  const clean = () => {
    switch (tool) {
      case "createDocument":
        return withFields(input, { title: label, content: body(written.document) });
      case "createCodeDocument":
        return withFields(input, { title: label, fileName: label, language: label, content: body(written.code) });
      case "editDocument":
        return withFields(input, { edits: edits(isCode((input as Input | null)?.documentId) ? written.code : written.document) });
      case "createInlineHtml":
      case "createHtmlPage":
        return withFields(input, { title: label, html: body(written.page) });
      case "createReactArtifact":
        return withFields(input, {
          title: label,
          code: body(written.page),
          bindings: (value) => each(value, (binding) => withFields(binding, { label })),
        });
      case "editHtml":
        return withFields(input, { edits: edits(written.page) });
      case "createChart":
        return withFields(input, {
          title: label,
          subtitle: label,
          categories: (value) => each(value, label),
          series: (value) => each(value, (series) => (typeof series === "string" ? label(series) : withFields(series, { name: label }))),
          xLabel: label,
          yLabel: label,
          source: label,
        });
      default:
        return input;
    }
  };
  const kept = clean();
  return isEmpty ? null : { input: kept };
}
