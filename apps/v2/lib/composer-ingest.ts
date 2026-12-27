"use client";

/* Bridges quote affordances into the composer. The chat face registers an
   insert handler (module-level, mirrors lib/toasts.ts); document selections
   and selected message text can then hand it a formatted quote. */

type QuoteInsertFn = (quote: string) => boolean;

let insertFn: QuoteInsertFn | null = null;

/** The chat face registers (and tears down) its insert handler here. */
export function registerQuoteInsert(fn: QuoteInsertFn | null) {
  insertFn = fn;
}

/** Selected text as quoted lines. The text box turns a carriage return into a
 *  new line, so every kind of line break starts a quoted line of its own. */
export function quoted(text: string): string {
  return text
    .split(/\r\n?|[\n\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join("\n");
}

/** Insert an already-formatted message quote into the mounted composer. */
export function insertComposerQuote(quote: string): boolean {
  return insertFn?.(quote) ?? false;
}

/**
 * Drop a text selection from a whirl-authored document into the composer,
 * naming the source document (and its id) and quoting the selection so the
 * model can target it with editDocument. Returns false when no composer is
 * mounted to receive it.
 */
export function addDocumentSelection({
  documentId,
  title,
  selectedText,
}: {
  documentId: string;
  title: string;
  selectedText: string;
}): boolean {
  const trimmed = selectedText.trim();
  if (!trimmed) return false;
  const quote = [
    `Selection from the document "${title}" (document id: ${documentId}):`,
    "",
    quoted(trimmed),
    "",
    "",
  ].join("\n");
  return insertComposerQuote(quote);
}
