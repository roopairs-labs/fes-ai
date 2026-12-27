import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ownWordsSince } from "../inference/webLinks";
import { atoms } from "./chatTerm";
import type { StoreSearchResult } from "./types";

/* The words in a chat that may go to the stores without asking: what the
   person typed, and what a search in this chat already sent. Their messages
   also hold words they only passed on: a quote from a reply, a form's
   questions and the options they picked, a file's name. Those are left out,
   so chatTerm.ts can't take the assistant's words for theirs. */

/** The newest messages read. */
const MAX_MESSAGES = 100;

const QUOTED_LINE = /^\s*>.*$/gm;

/** The words a form put on screen, and the names of files attached to it. */
function formWords(reply: Doc<"messages">): Set<string> {
  const shown = (reply.phases ?? []).flatMap((phase) =>
    phase.kind === "question"
      ? [
          ...(phase.questions ?? []).flatMap(({ header, prompt, options }) => [
            header ?? "",
            prompt,
            ...(options ?? []).map(({ label }) => label),
          ]),
          ...(phase.answers ?? []).flatMap(({ attachments }) => attachments ?? []),
        ]
      : [],
  );
  return new Set(shown.flatMap(atoms));
}

/** The text without those words, cut where each one was. */
function without(words: ReadonlySet<string>, text: string): string[] {
  if (words.size === 0) return [text];
  const pieces: string[][] = [[]];
  for (const word of text.split(/\s+/)) {
    if (atoms(word).every((atom) => words.has(atom))) pieces.push([]);
    else pieces[pieces.length - 1].push(word);
  }
  return pieces.filter((piece) => piece.length > 0).map((piece) => piece.join(" "));
}

/** What this reply's searches sent. A person who pressed Search on a card has
 *  approved its words, and asking about them again would be odd. */
function sentWords(reply: Doc<"messages">): string[] {
  return (reply.phases ?? []).flatMap((phase) => {
    const search = phase.kind === "fes_products" ? (phase.fes as StoreSearchResult | undefined) : undefined;
    return search?.output.status === "searched" ? [search.input.term] : [];
  });
}

/** Those words in the chat, up to the reply being written. */
export async function typedInChat(
  ctx: QueryCtx,
  { thread, reply }: { thread: Doc<"threads">; reply: Doc<"messages"> },
): Promise<string[]> {
  const newest = await ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", thread._id).lte("createdAt", reply.createdAt),
    )
    .order("desc")
    .take(MAX_MESSAGES);
  const rows = newest.reverse();
  // A full page can begin right after a form it doesn't hold, so start at a reply.
  const start = rows.length < MAX_MESSAGES ? 0 : rows.findIndex(({ role }) => role === "assistant");
  const since = await ownWordsSince(ctx, thread);
  let shown = new Set<string>();
  return rows.slice(start).flatMap((row) => {
    if (row.role === "assistant") shown = formWords(row);
    if (row.approvalContinuation || row.createdAt < since) return [];
    return row.role === "assistant" ? sentWords(row) : without(shown, row.content.replace(QUOTED_LINE, " "));
  });
}
