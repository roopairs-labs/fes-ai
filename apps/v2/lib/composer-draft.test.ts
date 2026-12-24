// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import { mayOpenSentThread } from "./thread-route";
import {
  captureComposerDraft,
  currentPath,
  clearSentDraft,
  clearSentPlainDraft,
  composerInstanceKey,
  getComposerDraft,
  plainDraftVersion,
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

describe("a plain send or queue that lands late clears only its own, unchanged draft", () => {
  for (const path of ["send", "queue"]) {
    test(`${path}: slow, then the user moves to a locked chat and types: the locked draft stays, the plain one clears`, () => {
      setComposerDraft("plain question");
      const version = plainDraftVersion(); // taken as the send starts
      setComposerDraftScope(lockedA()); // moved to a locked chat
      setComposerDraft("locked secret");
      clearSentPlainDraft(version); // the late success
      expect(getComposerDraft()).toBe("locked secret");
      setComposerDraftScope(null); // back to an ordinary chat
      expect(getComposerDraft()).toBe("");
    });

    test(`${path}: slow, and the user typed something new meanwhile: kept`, () => {
      setComposerDraft("plain question");
      const version = plainDraftVersion();
      setComposerDraft("next question");
      clearSentPlainDraft(version);
      expect(getComposerDraft()).toBe("next question");
    });

    test(`${path}: lands with nothing changed: cleared as before`, () => {
      setComposerDraft("plain question");
      clearSentPlainDraft(plainDraftVersion());
      expect(getComposerDraft()).toBe("");
    });
  }

  test("a send started from a locked scope never clears anything", () => {
    setComposerDraft("plain draft");
    setComposerDraftScope(lockedA());
    expect(plainDraftVersion()).toBeNull();
    clearSentPlainDraft(plainDraftVersion());
    setComposerDraftScope(null);
    expect(getComposerDraft()).toBe("plain draft");
  });
});

describe("the composer instance (pending paste, attachments) follows the locked session", () => {
  test("one instance for every ordinary chat", () => {
    expect(composerInstanceKey(null)).toBe("plain");
  });

  test("a new instance on entering or leaving a locked chat, relock, unlock and sign-out", () => {
    const keys = [
      composerInstanceKey(null),
      composerInstanceKey(lockedA(1)),
      composerInstanceKey(lockedA(null)), // relocked
      composerInstanceKey(lockedA(2)), // unlocked again
      composerInstanceKey(lockedA(2, "")), // signed out
      composerInstanceKey({ ...lockedA(2), threadId: "locked-c" }), // another locked chat
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("Send captures the draft's version with its text, before the upload wait", () => {
  test("typing during the attachment wait survives the send's success", () => {
    setComposerDraft("message with a file");
    // Send pressed: text and version taken together, synchronously.
    const versionAtDispatch = plainDraftVersion();
    // Uploads still in flight; the user keeps typing.
    setComposerDraft("message with a file, and more");
    // Uploads land, the send goes out and succeeds.
    clearSentPlainDraft(versionAtDispatch);
    expect(getComposerDraft()).toBe("message with a file, and more");
  });
});

describe("a locked send clears only its own, unchanged draft (image still reading at Send)", () => {
  test("untouched: the send clears the box", () => {
    setComposerDraftScope(lockedA(1));
    setComposerDraft("original");
    const capture = captureComposerDraft(); // Send pressed
    clearSentDraft(capture); // image read, message left
    expect(getComposerDraft()).toBe("");
  });

  test("an edit typed before the image resolved is kept", () => {
    setComposerDraftScope(lockedA(1));
    setComposerDraft("original");
    const capture = captureComposerDraft();
    setComposerDraft("new text");
    clearSentDraft(capture);
    expect(getComposerDraft()).toBe("new text");
  });

  test("relock and unlock again: the new session's text is never cleared by the old send", () => {
    setComposerDraftScope(lockedA(1));
    setComposerDraft("original");
    const capture = captureComposerDraft();
    setComposerDraftScope(lockedA(null));
    setComposerDraftScope(lockedA(2));
    setComposerDraft("new text");
    clearSentDraft(capture);
    expect(getComposerDraft()).toBe("new text");
    expect(capture.scope).toEqual(lockedA(1)); // the session the text was typed in
  });

  test("the capture is a copy: later scope changes don't rewrite it", () => {
    const scope = lockedA(1);
    setComposerDraftScope(scope);
    const capture = captureComposerDraft();
    scope.session = 9;
    expect(capture.scope?.session).toBe(1);
  });

  test("an ordinary send's capture never touches a locked chat's draft", () => {
    setComposerDraft("plain");
    const capture = captureComposerDraft();
    expect(capture.scope).toBeNull();
    setComposerDraftScope(lockedA(1));
    setComposerDraft("locked text");
    clearSentDraft(capture);
    expect(getComposerDraft()).toBe("locked text");
    setComposerDraftScope(null);
    expect(getComposerDraft()).toBe("");
  });
});

describe("a refused locked send never restores into a newer unlock", () => {
  test("relock, unlock again, refused: the new session's empty box stays empty", () => {
    setComposerDraftScope(lockedA(1));
    setComposerDraft("original");
    const capture = captureComposerDraft(); // Send pressed in unlock 1
    setComposerDraftScope(lockedA(null)); // relocked: unlock 1 is over
    setComposerDraftScope(lockedA(2)); // unlocked again
    // The refusal restores only into the exact captured session.
    setLockedComposerDraft(capture.scope!, (current) => (current === "" ? "original" : current));
    expect(getComposerDraft()).toBe("");
  });
});

describe("the page a send started on is captured with the text", () => {
  test("leaving home during the upload wait doesn't move the captured path", () => {
    const g = globalThis as { window?: unknown };
    const before = g.window;
    const fakeWindow = { location: { pathname: "/" } };
    g.window = fakeWindow;
    try {
      const capture = captureComposerDraft(); // Send pressed on home
      fakeWindow.location.pathname = "/thread/locked-b"; // user moved on
      expect(capture.path).toBe("/");
      expect(mayOpenSentThread(capture.path, currentPath())).toBe(false);
    } finally {
      g.window = before;
    }
  });
});

describe("a question's Done (attachment still uploading) never clears a draft", () => {
  test("typed in locked chat B meanwhile: B's text survives A's answer", () => {
    const capture = captureComposerDraft({ fromDraft: false }); // Done in A
    setComposerDraftScope({ userId: "user_1", threadId: "locked-b", session: 2 });
    setComposerDraft("new draft");
    clearSentDraft(capture); // A's answer landed
    expect(getComposerDraft()).toBe("new draft");
  });

  test("ordinary typing meanwhile survives too", () => {
    const capture = captureComposerDraft({ fromDraft: false });
    setComposerDraft("new draft");
    clearSentDraft(capture);
    expect(getComposerDraft()).toBe("new draft");
  });

  test("an untouched draft typed before Done is not the answer: it stays", () => {
    setComposerDraft("half a thought");
    const capture = captureComposerDraft({ fromDraft: false });
    clearSentDraft(capture);
    expect(getComposerDraft()).toBe("half a thought");
  });
});
