// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import { leaveText, typeText, unsavedText } from "./saved-text";

/* A stand-in for the server: each save waits until the test answers it. */
let sent: { text: string; answer: (failure?: Error) => void }[] = [];
let box = 0;
let id = "";
const saver = {
  save: (text: string) =>
    new Promise<void>((resolve, reject) => {
      sent.push({
        text,
        answer: (failure) => (failure ? reject(failure) : resolve()),
      });
    }),
  problem: "Couldn't save your name.",
};
const sentTexts = () => sent.map(({ text }) => text);

beforeEach(() => {
  sent = [];
  id = `box-${box++}`;
});

describe("leaving a box", () => {
  test("nobody typed in: nothing is saved, whatever is stored by now", async () => {
    expect(await leaveText(id, "Written in another tab.", saver)).toBe("nothing");
    expect(sent).toEqual([]);
  });

  test("saves what was typed, without the spaces around it", async () => {
    typeText(id, "  Dana ");
    const left = leaveText(id, "Sam", saver);
    expect(unsavedText(id)).toMatchObject({ text: "Dana", status: "saving" });
    sent[0].answer();
    expect(await left).toBe("saved");
    expect(sentTexts()).toEqual(["Dana"]);
    expect(unsavedText(id)).toBeUndefined();
  });

  test("typed back to what's stored: nothing to save", async () => {
    typeText(id, "Sam ");
    expect(await leaveText(id, "Sam", saver)).toBe("nothing");
    expect(sent).toEqual([]);
    expect(unsavedText(id)).toBeUndefined();
  });

  test("before anyone knows what's stored, an emptied box still counts", async () => {
    typeText(id, "");
    const left = leaveText(id, undefined, saver);
    sent[0].answer();
    expect(await left).toBe("saved");
    expect(sentTexts()).toEqual([""]);
  });
});

describe("typing again while a save is running", () => {
  test("left again: the newer text is saved after it", async () => {
    typeText(id, "First version.");
    const left = leaveText(id, "", saver);
    typeText(id, "Second version.");
    await leaveText(id, "", saver);
    expect(sentTexts()).toEqual(["First version."]);
    sent[0].answer();
    await Promise.resolve();
    expect(unsavedText(id)).toMatchObject({ text: "Second version.", status: "saving" });
    sent[1].answer();
    expect(await left).toBe("saved");
    expect(sentTexts()).toEqual(["First version.", "Second version."]);
    expect(unsavedText(id)).toBeUndefined();
  });

  test("still typing: the newer text waits until they leave", async () => {
    typeText(id, "First version.");
    const left = leaveText(id, "", saver);
    typeText(id, "Second ver");
    sent[0].answer();
    expect(await left).toBe("nothing");
    expect(sentTexts()).toEqual(["First version."]);
    expect(unsavedText(id)).toMatchObject({ text: "Second ver", status: "typing" });
  });

  test("left again without a change: it's saved once", async () => {
    typeText(id, "Dana");
    const left = leaveText(id, "Sam", saver);
    await leaveText(id, "Sam", saver);
    sent[0].answer();
    expect(await left).toBe("saved");
    expect(sentTexts()).toEqual(["Dana"]);
  });
});

describe("a save that fails", () => {
  test("keeps the text and says why until a later one works", async () => {
    typeText(id, "Dana");
    const left = leaveText(id, "Sam", saver);
    sent[0].answer(new Error("Offline"));
    expect(await left).toBe("failed");
    const failed = { text: "Dana", status: "failed", problem: "Couldn't save your name." };
    expect(unsavedText(id)).toMatchObject(failed);
    typeText(id, "Dana O");
    expect(unsavedText(id)).toMatchObject({ ...failed, text: "Dana O" });

    const again = leaveText(id, "Sam", saver);
    expect(unsavedText(id)).toMatchObject({ status: "saving", problem: null });
    sent[1].answer();
    expect(await again).toBe("saved");
    expect(unsavedText(id)).toBeUndefined();
  });

  test("keeps the newest text, not the one it was sending", async () => {
    typeText(id, "First version.");
    const left = leaveText(id, "", saver);
    typeText(id, "Second version.");
    await leaveText(id, "", saver);
    sent[0].answer(new Error("Offline"));
    expect(await left).toBe("failed");
    expect(sentTexts()).toEqual(["First version."]);
    expect(unsavedText(id)).toMatchObject({ text: "Second version.", status: "failed" });
  });

  test("uses the failure's own words when there are some", async () => {
    typeText(id, "D@na");
    const left = leaveText(id, "Sam", {
      ...saver,
      explain: (cause, problem) => (cause instanceof Error ? cause.message : problem),
    });
    sent[0].answer(new Error("Names can't have an @ in them."));
    await left;
    expect(unsavedText(id)?.problem).toBe("Names can't have an @ in them.");
  });
});
