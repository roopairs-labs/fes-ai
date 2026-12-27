import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ownWordsSince } from "../inference/webLinks";
import type { ChatWords } from "./chatTerm";
import { openText } from "./privateText";
import type { StoreSearchResult } from "./types";

/* The words in a chat that may go to the stores without asking: what the
   person typed, and what a search in this chat already sent. Only a message
   marked as typed lends its words, so one without the mark costs a press of
   Search and nothing else. */

/** The newest messages read. */
const MAX_MESSAGES = 100;
/** Nobody types more than this. A longer message is a pasted document, and its
 *  words wait like a file's do. */
const MAX_TYPED = 20_000;

const SELECTION = /Selection from the document "|" \(document id: /;
const QUOTE = /^[^\S\r\u2028\u2029]*>/m;

/** The lines of a message the person wrote themselves. "Add to chat" and Quote
 *  put lines in the message box too: a document's title, which can be any
 *  text, and lines that start with >. */
function ownLines(message: string): string {
  const lines = message.split("\n");
  const first = lines.findIndex((line) => SELECTION.test(line));
  const last = lines.findLastIndex((line) => SELECTION.test(line));
  return lines.filter((line, index) => (index < first || index > last) && !QUOTE.test(line)).join("\n");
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
): Promise<ChatWords> {
  const newest = await ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", thread._id).lte("createdAt", reply.createdAt),
    )
    .order("desc")
    .take(MAX_MESSAGES);
  const since = await ownWordsSince(ctx, thread);

  const open: string[] = [];
  const said: string[] = [];
  for (const row of newest.reverse()) {
    if (row.role === "assistant") {
      if (row.createdAt >= since) open.push(...sentWords(row));
      continue;
    }
    if (row.content.length > MAX_TYPED) continue;
    const text = ownLines(row.content);
    said.push(text);
    if (row.typed) open.push(openText(text));
  }
  return { open, said };
}
