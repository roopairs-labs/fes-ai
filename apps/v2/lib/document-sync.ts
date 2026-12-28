import { mergeText } from "@whirl/backend/convex/inference/textMerge";

const SAVE_DELAY_MS = 600;
/** Someone who types without a pause is saved this often. */
const LONGEST_WAIT_MS = 3000;
/** How soon to look again whether a letter being put together is finished. */
const COMPOSING_MS = 100;

/** The editor a document is open in. */
export type Surface = {
  isCode: boolean;
  /** Shows other text in place, around the caret, and says how it reads now.
   *  It isn't reported as typing. */
  replace(text: string, options?: { flash?: boolean }): string;
  /** The way this editor writes `text`, so that its own formatting doesn't
   *  count as a change. */
  normalize(text: string): string;
  /** A letter is being put together (Japanese, or an accent on a phone).
   *  Changing the text now would break it. */
  isComposing(): boolean;
};

/** A document's text on the server. A later copy has a higher version. */
export type ServerCopy = { text: string; version: number };

export type SaveDocument = (edit: { content: string; base: string; shownBase?: string }) => Promise<{
  version: number;
  /** What the document says now, if it had changed since `base`. */
  merged: string | null;
  bothKept: boolean;
}>;

export type Listeners = {
  /** Whether the last save failed, and what was typed is only here. */
  onFailed: (failed: boolean) => void;
  /** The same words were changed twice at once. Both versions are in the text. */
  onBothKept: (isClosed: boolean) => void;
  /** An edit couldn't be saved after the editor closed. It's still here. */
  onUnsaved: () => void;
};

/**
 * Keeps an open editor and the server's copy the same while the person types
 * in one and FES AI, or another tab, changes the other.
 *
 * A save says which copy it was made to, so the server can add it to a newer
 * one. A newer copy that comes in is put together with what was typed here.
 * One save is on its way at a time: until it's answered, nobody knows whether
 * the server's copy has it.
 */
export class DocumentSync {
  /** The server's text the editor last agreed with. */
  private base = "";
  /** The same text the way the editor writes it, or null until it's needed. */
  private shownBase: string | null = null;
  private version = -1;
  /** What the editor says. */
  private text = "";
  private newer: ServerCopy | null = null;
  private surface: Surface | null = null;
  private sending: { text: string } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private unsentSince: number | null = null;
  private composingTimer: ReturnType<typeof setTimeout> | undefined;
  private isClosed = false;
  private isWritten = true;
  private listeners: Listeners = { onFailed: () => {}, onBothKept: () => {}, onUnsaved: () => {} };

  constructor(private readonly save: SaveDocument) {}

  get isAttached() {
    return this.surface !== null;
  }

  private get isUnsaved() {
    return this.shownBase !== null && this.text !== this.shownBase;
  }

  /** Whether something typed isn't on the server yet, as far as anyone knows. */
  get isUnsent() {
    return this.sending !== null || this.isUnsaved;
  }

  /** Closed, with nothing left to keep it for. */
  get isDone() {
    return this.isClosed && !this.isUnsent;
  }

  /** What an editor that opens now has to show, or null before the first copy. */
  get current() {
    return this.version < 0 ? null : this.text;
  }

  /** Whether someone can type in it, rather than FES AI writing it. */
  get isTypedIn() {
    return !this.isWritten;
  }

  open(listeners: Listeners) {
    this.listeners = listeners;
    this.isClosed = false;
  }

  /** Sends what is left. */
  close() {
    this.detach();
    this.isClosed = true;
    this.flush();
  }

  /** Text nobody has typed in yet: on load, and while FES AI writes it. */
  start({ text, version }: ServerCopy, { isWriting }: { isWriting: boolean }) {
    this.base = this.text = text;
    this.shownBase = null;
    this.version = version;
    this.isWritten = isWriting;
    if (this.surface && !isWriting) this.attach(this.surface);
  }

  attach(surface: Surface) {
    this.surface = surface;
    const shown = surface.replace(this.text);
    if (!this.isUnsaved) this.shownBase = shown;
    this.text = shown;
    this.takeNewer();
    /* Left over from before it was closed. */
    if (this.isUnsaved && !this.sending) this.saveSoon();
  }

  detach() {
    this.surface = null;
    clearTimeout(this.composingTimer);
  }

  typed(text: string) {
    this.text = text;
    if (this.isUnsaved || this.sending) this.saveSoon();
    else this.stopWaiting();
  }

  receive(copy: ServerCopy) {
    if (copy.version <= Math.max(this.version, this.newer?.version ?? -1)) return;
    this.newer = copy;
    this.takeNewer();
  }

  /** Sends what is waiting now, or right after the save that's on its way. */
  flush = () => {
    this.stopWaiting();
    this.takeNewer();
    if (!this.sending) this.send();
  };

  /** The page may be gone before any answer, so nothing can wait for one. */
  leave = () => {
    this.stopWaiting();
    this.send();
  };

  private saveSoon() {
    this.unsentSince ??= Date.now();
    const longest = this.unsentSince + LONGEST_WAIT_MS - Date.now();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(this.flush, Math.max(0, Math.min(SAVE_DELAY_MS, longest)));
  }

  private stopWaiting() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.unsentSince = null;
  }

  private send() {
    const { text } = this;
    if (this.sending ? this.sending.text === text : !this.isUnsaved) return;
    /* The server takes one page's saves in order, so it will have the one
       that's still on its way. */
    const base = this.sending?.text ?? this.base;
    const shownBase = this.sending?.text ?? this.shownBase ?? base;
    const sending = { text };
    this.sending = sending;
    this.save({ content: text, base, ...(shownBase === base ? {} : { shownBase }) }).then(
      ({ version, merged, bothKept }) => {
        if (this.sending !== sending) return;
        this.base = this.shownBase = text;
        this.version = version;
        if (this.newer && this.newer.version <= version) this.newer = null;
        if (merged !== null) this.newer ??= { text: merged, version };
        if (bothKept) this.listeners.onBothKept(this.isClosed);
        this.settle(false);
      },
      () => {
        if (this.sending === sending) this.settle(true);
      },
    );
  }

  private settle(didFail: boolean) {
    this.sending = null;
    this.takeNewer();
    this.listeners.onFailed(didFail && this.isUnsaved);
    if (!this.isUnsaved) this.stopWaiting();
    else if (!didFail && !this.saveTimer) this.send();
    else if (didFail && this.isClosed) this.listeners.onUnsaved();
  }

  private takeNewer() {
    const { newer, surface } = this;
    /* Once the editor is closed, the server puts the last save together. */
    if (!newer || !surface || this.sending) return;
    if (surface.isComposing()) {
      clearTimeout(this.composingTimer);
      this.composingTimer = setTimeout(() => this.takeNewer(), COMPOSING_MS);
      return;
    }
    this.newer = null;
    this.version = newer.version;
    if (newer.text === this.base) return;

    this.base = newer.text;
    const theirs = surface.normalize(newer.text);
    if (!this.isUnsaved) {
      this.text = this.shownBase = surface.replace(theirs, { flash: true });
      return;
    }
    const { text, bothKept } = mergeText(
      { base: surface.normalize(this.shownBase ?? ""), mine: this.text, theirs },
      { isCode: surface.isCode },
    );
    this.shownBase = theirs;
    this.text = surface.replace(text, { flash: true });
    if (bothKept) this.listeners.onBothKept(false);
  }
}
