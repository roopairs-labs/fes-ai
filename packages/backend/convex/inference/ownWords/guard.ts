import type { OwnWords } from "./match";

/* Keeps what FES AI told the model out of what a person reads. The rules in
   prompts.ts ask for that, and a model can still copy a tool's answer into its
   reply. This isn't a check on what a reply may say: only our own words come
   out, letter for letter, and only the ones this reply's model was given
   (heard.ts). In place of a failed call's JSON and advice comes one sentence. */

const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})[^\n`]*(?:\n|$)/;
/** What is left of our JSON after a model cut it short: "...", or its brackets. */
const LEFTOVER = /^[.\u2026"}\]]/;

/**
 * Reads one reply as it is written. Pieces can be cut anywhere: `push` returns
 * the text that may be shown now, and `end` what was still waiting. `end` can
 * come after every step, and more text can follow. Until the model is given
 * something of ours, every piece passes straight through.
 */
export function createOwnWordsGuard(words: OwnWords, { silent = false }: { silent?: boolean } = {}) {
  /** Text that may still turn out to be ours. */
  let waiting = "";
  /** The character before it, as the model wrote it. */
  let before = "\n";
  /** Right after a copy, and whether a line ended since. */
  let cut: { newLine: boolean } | null = null;
  let trimsLeftover = false;
  /** The end of what was shown. */
  let shown = "";
  const said = new Set<string>();
  let tookOut = false;
  /** A code block that opened right before a copy. It is shown once there is
   *  something else to put in it. */
  let heldFence = "";
  let inFence = false;
  /** The held block was dropped, so the line that closes it goes too. */
  let dropsClosing = false;

  const show = (text: string): string => {
    if (!text) return "";
    let ready = text;
    if (cut) {
      const start = text.search(/\S/);
      cut.newLine ||= (start < 0 ? text : text.slice(0, start)).includes("\n");
      if (start < 0) return "";
      ready = text.slice(start);
      const lineEnds = /\n*$/.exec(shown)![0].length;
      if (heldFence) ready = `${"\n".repeat(shown && !lineEnds ? 2 : 0)}${heldFence}${ready}`;
      else if (shown && (cut.newLine || lineEnds)) ready = "\n".repeat(Math.max(0, 2 - lineEnds)) + ready;
      else if (shown && !/\s$/.test(shown) && !/^[.,;:!?)]/.test(ready)) ready = ` ${ready}`;
      if (heldFence) inFence = true;
      heldFence = "";
      cut = null;
    }
    shown = (shown + ready).slice(-4);
    return ready;
  };

  const drop = (instead: string | undefined): string => {
    tookOut = true;
    let ready = "";
    if (instead && !silent && !said.has(instead)) {
      said.add(instead);
      if (heldFence) {
        heldFence = "";
        dropsClosing = true;
        inFence = false;
      }
      cut ??= { newLine: false };
      ready = show(instead);
    }
    cut = { newLine: false };
    return ready;
  };

  const read = (last: boolean): string => {
    if (words.isEmpty()) {
      const all = waiting;
      waiting = "";
      if (all) before = all.at(-1)!;
      return show(all);
    }
    let ready = "";
    let from = 0;
    let at = 0;
    const flush = () => {
      ready += show(waiting.slice(from, at));
      from = at;
    };
    const place = (index: number) => ({
      before: waiting[index - 1] ?? before,
      following: cut !== null && !waiting.slice(from, index).trim(),
      last,
    });
    while (at < waiting.length) {
      if (trimsLeftover) {
        if (LEFTOVER.test(waiting.slice(at))) {
          at += 1;
          from = at;
          continue;
        }
        trimsLeftover = false;
      }
      if (place(at).before === "\n") {
        const rest = waiting.slice(at);
        const fence = FENCE_LINE.exec(rest)?.[0];
        if (!last && (fence ? !fence.endsWith("\n") : /^ {0,3}(?:`{1,2}|~{1,2})?$/.test(rest))) break;
        if (fence) {
          const inside = at + fence.length + /^\s*/.exec(rest.slice(fence.length))![0].length;
          if (dropsClosing || (heldFence && !waiting.slice(from, at).trim())) {
            // Nothing of the model's own was in it.
            flush();
            heldFence = "";
            dropsClosing = false;
            at += fence.length;
            from = at;
            if (cut) cut.newLine = true;
            continue;
          }
          if (inFence) inFence = false;
          else {
            if (inside >= waiting.length && !last) break;
            const found = words.find(waiting, inside, { ...place(inside), before: "\n", following: false });
            if (found === "wait") break;
            if (found) {
              flush();
              heldFence = `${fence.trimEnd()}\n`;
              cut ??= { newLine: true };
              at = inside;
              from = at;
              continue;
            }
            inFence = true;
          }
          at += fence.length;
          continue;
        }
      }
      if (/\s/.test(waiting[at]!)) {
        at += 1;
        continue;
      }
      const found = words.find(waiting, at, place(at));
      if (found === "wait") break;
      if (!found) {
        at += 1;
        continue;
      }
      flush();
      ready += drop(found.instead);
      trimsLeftover = found.cutOff === true;
      at = found.end;
      from = at;
    }
    flush();
    if (at > 0) before = waiting[at - 1]!;
    waiting = waiting.slice(at);
    return ready;
  };

  return {
    push(piece: string): string {
      waiting += piece;
      return read(false);
    },
    end(): string {
      const rest = read(true);
      heldFence = "";
      cut = null;
      trimsLeftover = false;
      before = "\n";
      return rest;
    },
    /** Whether anything was taken out. */
    hasCut: () => tookOut,
  };
}
