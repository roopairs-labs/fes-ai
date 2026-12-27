import type { RequestFields } from "./request-service-form";

/* What someone typed on a card's Request service form and hasn't sent. Closing
   the form, on purpose or by a stray click, keeps it for the next time that
   card is opened. Memory only, and only for the last few cards. */

const MAX_DRAFTS = 20;

const drafts = new Map<string, RequestFields>();

export function draftFor(card: string): RequestFields | undefined {
  return drafts.get(card);
}

export function keepDraft(card: string, fields: RequestFields) {
  drafts.delete(card);
  drafts.set(card, fields);
  for (const oldest of drafts.keys()) {
    if (drafts.size <= MAX_DRAFTS) break;
    drafts.delete(oldest);
  }
}

/** The request was recorded, or the person chose Cancel. */
export function dropDraft(card: string) {
  drafts.delete(card);
}
