// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import {
  getComposerDraft,
  setComposerDraft,
  setComposerDraftScope,
  setLockedComposerDraft,
  type LockedDraftScope,
} from "./composer-draft";

/* What the chat face does: set the scope on entering a locked chat (one
   user, one chat, one unlock), null for an ordinary chat or on unmount. */
const lockedA = (session: number | null = 1, userId = "user_1"): LockedDraftScope => ({
  userId,
  threadId: "locked-a",
  session,
});

beforeEach(() => {
  setComposerDraftScope(null);
  setComposerDraft("");
});

describe("locked chat drafts stay in their locked session", () => {
  test("typed locked text is gone after navigating to ordinary chat B", () => {
    setComposerDraftScope(lockedA());
    setComposerDraft("secret prompt");
    setComposerDraftScope(null); // chat B
    expect(getComposerDraft()).toBe("");
    // And coming back to A doesn't bring it back.
    setComposerDraftScope(lockedA());
    expect(getComposerDraft()).toBe("");
  });

  test("text restored after a failed send, then navigating to B: gone", () => {
    setComposerDraftScope(lockedA());
    const scope = lockedA();
    setLockedComposerDraft(scope, () => "restored secret");
    expect(getComposerDraft()).toBe("restored secret");
    setComposerDraftScope(null);
    expect(getComposerDraft()).toBe("");
  });

  test("a send that fails after the user moved on writes nothing anywhere", () => {
    setComposerDraftScope(lockedA());
    const scope = lockedA();
    setComposerDraftScope(null); // moved to B
    setLockedComposerDraft(scope, () => "late secret");
    expect(getComposerDraft()).toBe("");
    setComposerDraftScope({ ...scope, threadId: "locked-c" }); // another locked chat
    setLockedComposerDraft(scope, () => "late secret");
    expect(getComposerDraft()).toBe("");
  });

  test("a relock wipes it, and a fresh unlock starts empty", () => {
    setComposerDraftScope(lockedA(1));
    setComposerDraft("secret prompt");
    setComposerDraftScope(lockedA(null)); // relocked
    expect(getComposerDraft()).toBe("");
    setComposerDraftScope(lockedA(2)); // unlocked again
    expect(getComposerDraft()).toBe("");
    // A late restore aimed at the old unlock is dropped.
    setLockedComposerDraft(lockedA(1), () => "late secret");
    expect(getComposerDraft()).toBe("");
  });

  test("signing out (or another user) wipes it", () => {
    setComposerDraftScope(lockedA(1, "user_1"));
    setComposerDraft("secret prompt");
    setComposerDraftScope(lockedA(1, "")); // signed out
    expect(getComposerDraft()).toBe("");
    setComposerDraftScope(lockedA(1, "user_1"));
    setComposerDraft("secret prompt");
    setComposerDraftScope(lockedA(1, "user_2"));
    expect(getComposerDraft()).toBe("");
  });

  test("a remount (unmount sets null, then the same scope again) starts empty", () => {
    setComposerDraftScope(lockedA());
    setComposerDraft("secret prompt");
    setComposerDraftScope(null);
    setComposerDraftScope(lockedA());
    expect(getComposerDraft()).toBe("");
  });

  test("text typed before unlocking carries into that chat's unlock only", () => {
    setComposerDraftScope(lockedA(null));
    setComposerDraft("typed while locked");
    setComposerDraftScope(lockedA(3));
    expect(getComposerDraft()).toBe("typed while locked");
  });
});

describe("the ordinary draft is unchanged", () => {
  test("plain text carries between ordinary chats and survives a locked visit", () => {
    setComposerDraft("plain draft");
    expect(getComposerDraft()).toBe("plain draft");
    setComposerDraftScope(lockedA());
    expect(getComposerDraft()).toBe("");
    setComposerDraft("secret prompt");
    setComposerDraftScope(null);
    expect(getComposerDraft()).toBe("plain draft");
  });

  test("patch writers still append", () => {
    setComposerDraft("a");
    setComposerDraft((current) => `${current}b`);
    expect(getComposerDraft()).toBe("ab");
  });
});
