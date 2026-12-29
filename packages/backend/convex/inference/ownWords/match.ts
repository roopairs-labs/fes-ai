import type { OwnText } from "./heard";

/* Finds a copy of our own words at one place in a reply. Whitespace doesn't
   count, and everything else has to be the same, letter for letter. */

/** The shortest sentence for the model that can't be a person's by chance. */
const MIN_WORDS = 18;

export type Found = {
  /** Where the copy ends. */
  end: number;
  instead?: string;
  /** It broke off before our text did. */
  cutOff?: boolean;
};

export type OwnWords = {
  add: (texts: OwnText[], tags: string[]) => void;
  /** Whether the model was given anything of ours to copy. */
  isEmpty: () => boolean;
  /** The copy that starts at `at`, "wait" when more text has to come first, or
   *  null. */
  find: (reply: string, at: number, options: Where) => Found | "wait" | null;
};
type Where = {
  /** The character before this place. */
  before: string;
  /** Right after another copy. */
  following: boolean;
  /** No more text comes. */
  last: boolean;
};

const isSpace = (char: string) => /\s/.test(char);

export function createOwnWords(): OwnWords {
  const known = new Set<string>();
  const tags = new Set<string>();
  /** Every place a copy can start, by the first two letters there. */
  const starts = new Map<string, { own: OwnText; start: number }[]>();

  const findTag = (reply: string, at: number, last: boolean): Found | "wait" | null => {
    const rest = reply.slice(at, at + 400);
    const [open, name = ""] = /^<\/?([a-z_]*)/.exec(rest)!;
    const isWhole = open.length < rest.length;
    if (!(isWhole ? tags.has(name) : [...tags].some((tag) => tag.startsWith(name)))) return null;
    const tag = /^<\/?[a-z_]+(?: [a-z]+="[^"\n]*")?>/.exec(rest);
    if (tag) return { end: at + tag[0].length };
    if (!last) return /[\n>]/.test(rest) || rest.length === 400 ? null : "wait";
    return name.length > 8 && !rest.includes("\n") ? { end: reply.length } : null;
  };

  const findText = (
    reply: string,
    at: number,
    { own, start }: { own: OwnText; start: number },
    { following, last }: Where,
  ): Found | "wait" | null => {
    const { kind, chars, sentences, marks, instead } = own;
    let read = start;
    let index = at;
    /** The place in the reply after the last sentence that was copied whole. */
    let copied: number | null = null;
    let next = sentences.findIndex(({ end }) => end > start);
    let ours = following;
    let end = at;
    while (index < reply.length && read < chars.length) {
      if (isSpace(reply[index]!)) {
        index += 1;
        continue;
      }
      if (reply[index] !== chars[read]) break;
      index += 1;
      read += 1;
      end = index;
      const sentence = sentences[next];
      if (sentence?.end === read) {
        ours ||= sentence.forModel;
        next += 1;
        if (ours && (following || read - start >= MIN_WORDS)) copied = end;
      }
    }
    const isAll = read === chars.length;
    const ranOut = index === reply.length && !isAll;
    if (ranOut && !last) return "wait";
    if (kind === "json") {
      const isOurs = marks.some((mark) => start <= mark.start && read >= mark.end);
      return isOurs ? { end, instead, cutOff: !isAll } : null;
    }
    if (ranOut) {
      const since = read - Math.max(start, sentences[next - 1]?.end ?? 0);
      if (copied !== null || (sentences[next]!.forModel && since >= MIN_WORDS)) return { end, instead };
    }
    return copied === null ? null : { end: copied, instead };
  };

  return {
    isEmpty: () => starts.size === 0 && tags.size === 0,
    add(texts, names) {
      for (const name of names) tags.add(name);
      for (const own of texts) {
        const key = `${own.instead ?? ""}\n${own.chars}`;
        if (known.has(key)) continue;
        known.add(key);
        for (const start of own.starts) {
          const letters = own.chars.slice(start, start + 2);
          starts.set(letters, [...(starts.get(letters) ?? []), { own, start }]);
        }
      }
    },
    find(reply, at, options) {
      if (reply[at] === "<") {
        const tag = findTag(reply, at, options.last);
        if (tag) return tag;
      }
      if (/[\p{L}\p{N}]/u.test(options.before) && !options.following) return null;
      let second = at + 1;
      while (second < reply.length && isSpace(reply[second]!)) second += 1;
      if (second >= reply.length) {
        const couldStart = !options.last && [...starts.keys()].some((letters) => letters[0] === reply[at]);
        return couldStart ? "wait" : null;
      }
      let best: Found | null = null;
      for (const place of starts.get(reply[at]! + reply[second]!) ?? []) {
        const found = findText(reply, at, place, options);
        if (found === "wait") return "wait";
        if (found && found.end > (best?.end ?? at)) best = found;
      }
      return best;
    },
  };
}
