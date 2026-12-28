// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { mergeText, wordsOf } from "@whirl/backend/convex/inference/textMerge";
import { DocumentSync, type SaveDocument, type ServerCopy, type Surface } from "./document-sync";

/* Two tabs and FES AI write in one document at random, with slow and failing
   saves. At the end everyone has the same text, with every word in it. */

function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

/** What documents.ts does with a save. */
class Server {
  copy: ServerCopy = { text: "Eggs: 10.\n\nMilk: 6.\n\nButter: 4.", version: 1 };
  followers: ((copy: ServerCopy) => void)[] = [];

  write(text: string) {
    this.copy = { text, version: this.copy.version + 1 };
    const { copy } = this;
    for (const follow of this.followers) follow(copy);
    return copy.version;
  }

  save({ content, base, shownBase = base }: Parameters<SaveDocument>[0]) {
    const { text } = this.copy;
    const theirs = mergeText({ base, mine: shownBase, theirs: text }, { keep: "theirs" }).text;
    const next = mergeText({ base: shownBase, mine: content, theirs });
    const version = this.write(next.text);
    return { version, merged: next.text === content ? null : next.text, bothKept: next.bothKept };
  }
}

/** An editor that, like the real one, saves no space at the end of a line. */
function openTab(server: Server, random: (below: number) => number) {
  const tab = { text: "", caret: 0, added: [] as string[], isBroken: false };
  const surface: Surface = {
    isCode: false,
    isComposing: () => random(8) === 0,
    normalize: (text) => text.replace(/ +$/gm, ""),
    replace: (text) => {
      tab.caret = Math.min(tab.caret, text.length);
      return (tab.text = text);
    },
  };
  const later = (run: () => void) => setTimeout(run, random(2500));
  const sync = new DocumentSync(
    (edit) =>
      new Promise((resolve, reject) =>
        later(() => {
          if (tab.isBroken && random(3) === 0) return later(() => reject(new Error("Server Error")));
          const answer = server.save(edit);
          later(() => resolve(answer));
        }),
      ),
    { onFailed: () => {}, onBothKept: () => {}, onLost: () => {} },
  );
  server.followers.push((copy) => later(() => sync.receive(copy)));
  sync.open();
  sync.start(server.copy, { isWriting: false });
  sync.attach(surface);
  return { tab, sync };
}

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());

test("no word is lost and every copy ends up the same", async () => {
  const settle = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 100) {
      jest.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = randomFrom(seed);
    const server = new Server();
    const tabs = [openTab(server, random), openTab(server, random)];
    const added: string[] = [];
    for (const { tab } of tabs) tab.isBroken = random(2) === 0;
    for (let step = 0; step < 60; step += 1) {
      const who = random(5);
      const word = `w${step}`;
      if (who === 4) {
        const { text } = server.copy;
        const at = text.indexOf(["Eggs", "Milk", "Butter"][random(3)]);
        const line = random(3) === 0 ? `New ${word}.\n\n` : `${word} `;
        if (at >= 0) {
          server.write(text.slice(0, at) + line + text.slice(at));
          added.push(word);
        }
      } else {
        const { tab, sync } = tabs[who % 2];
        const ends = [...tab.text.matchAll(/$/gm)].map(({ index }) => index);
        const at = ends[random(ends.length)];
        tab.text = `${tab.text.slice(0, at)} ${word}${random(2) ? " " : ""}${tab.text.slice(at)}`;
        added.push(word);
        sync.typed(tab.text);
      }
      await settle(random(9) * 100);
    }
    for (const { tab } of tabs) tab.isBroken = false;
    for (let round = 0; round < 6; round += 1) {
      for (const { sync } of tabs) sync.flush();
      await settle(8000);
    }

    const words = wordsOf(server.copy.text);
    expect({ seed, lost: added.filter((word) => !words.includes(word)) }).toEqual({ seed, lost: [] });
    expect({ seed, twice: added.filter((word) => words.indexOf(word) !== words.lastIndexOf(word)) }).toEqual({ seed, twice: [] });
    const read = (text: string) => text.replace(/ +$/gm, "");
    for (const { tab } of tabs) expect({ seed, text: read(tab.text) }).toEqual({ seed, text: read(server.copy.text) });
  }
});
