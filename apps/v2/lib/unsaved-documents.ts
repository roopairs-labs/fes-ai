import type { DocumentSync } from "./document-sync";

/* The documents that are open, and closed ones with something typed that
   couldn't be saved. Opened again, one of those goes on where it was. */
export const documents = new Map<string, DocumentSync>();

/** Whether closing the page now could lose something typed in a document. */
export function hasUnsavedText(): boolean {
  return [...documents.values()].some(({ isUnsent }) => isUnsent);
}

/** Someone else has the page now, and can't save what the last person typed. */
export function forgetDocuments(): void {
  documents.clear();
}
