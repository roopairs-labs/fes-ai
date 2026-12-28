import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalQuery, type QueryCtx } from "../_generated/server";
import { resolveAgentForUser } from "../agents";
import { brandResourceUrls } from "../builtinSkills/brandResources";
import { isFesPhaseKind } from "../fes/kinds";
import { canUseThread } from "../sharing/threadAccess";

/* The links fetchUrl (webFetch.ts) may open in a chat: the ones the person
   wrote in it or saved in Settings, the ones a web search or a directory
   lookup returned, and the manufacturer pages in our own playbooks. They are
   read from saved rows. A link that appears only in a page, an attached file,
   an integration's result or the assistant's own words has to be pasted by
   the person first. */

/** The newest messages searched for links. */
const MAX_MESSAGES = 100;
/** How far a branch of a branch is followed back to the chat it began in. */
const MAX_BRANCH_HOPS = 10;
/** The links kept. Convex refuses an array of more than 8,192 values. */
const MAX_LINKS = 8_000;

/* A pasted link rarely stands alone: a bracket, a quote, another link or the
   next sentence touches it. So each one is read a few ways and every reading
   is listed. A reading is always a piece of the text itself. */
const LINK_CHAR = "[^\\s<>\"'`[\\]{}|\\\\^]";
/** Stops at brackets and quotes, for [text](link). */
const LINK_IN_MARKUP = new RegExp(`https?://${LINK_CHAR}+`, "gi");
/** Keeps them, for /parts?filter[brand]=Hobart. */
const WHOLE_LINK = /https?:\/\/[^\s<>"]+/gi;
/** Links joined without a space: link,link. */
const JOINED_LINK = /https?:\/\/(?:(?!https?:\/\/)[^\s<>"])+/gi;
/** "example.com/support", but not the domain of an email address. */
const BARE_LINK = new RegExp(
  `(?<![\\w@./:-])(?:[a-z0-9-]+\\.)+[a-z]{2,}(?![\\w@-])(?::\\d+)?(?:[/?#]${LINK_CHAR}*)?`,
  "gi",
);
/** Marks written right against a link that aren't part of it: curly quotes,
 *  Chinese and Japanese punctuation, long dashes and invisible spaces. */
const TOUCHING = /[“”‘’«»‹›、。，！？；：（）【】「」—–\u200b-\u200d\u2060\ufeff]/;
const SENTENCE_END = ").,;:!?*_~…";

/** A link without the punctuation of the sentence it ends. A closing bracket
 *  the link opened itself stays: /wiki/Fryer_(gas). */
function withoutSentenceEnd(link: string): string {
  let end = link.length;
  let unopened = link.split(")").length - link.split("(").length;
  while (SENTENCE_END.includes(link[end - 1])) {
    if (link[end - 1] === ")" && unopened-- <= 0) break;
    end -= 1;
  }
  return link.slice(0, end);
}

/** Every link in a piece of text, listed as written and without what
 *  touches it. */
export function linksInText(text: string): string[] {
  const full = [LINK_IN_MARKUP, WHOLE_LINK, JOINED_LINK].flatMap((pattern) => text.match(pattern) ?? []);
  const bare = (text.match(BARE_LINK) ?? []).map((link) => `https://${link}`);
  const readings = [...full, ...bare].flatMap((link) => [link, link.split(TOUCHING, 1)[0]]);
  return [...new Set(readings.flatMap((link) => [withoutSentenceEnd(link), link]))];
}

function parseLink(raw: string): URL | null {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") return null;
  url.hash = "";
  return url;
}

/** The page a link names, whatever its scheme, "www.", fragment or closing slash. */
function pageOf(url: URL): string {
  const host = url.host.replace(/^www\./, "");
  return `${host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

/**
 * Looks up the known link for the page someone asks to open. Returns the
 * known link itself, never the asked-for spelling, or null when the page is
 * not one of them. Another path or query on a known site is another page.
 */
export function linkMatcher(known: Iterable<string>): (asked: string) => string | null {
  const byPage = new Map<string, string>();
  for (const link of known) {
    const url = parseLink(link);
    if (url && !byPage.has(pageOf(url))) byPage.set(pageOf(url), url.href);
  }
  return (asked) => {
    const url = parseLink(asked);
    return (url && byPage.get(pageOf(url))) ?? null;
  };
}

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

const RESULT_LINK_FIELDS = new Set(["url", "websiteUrl", "website", "sourceUrl"]);

function linkFields(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(linkFields);
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) =>
    typeof value === "string" ? (RESULT_LINK_FIELDS.has(key) ? [value] : []) : linkFields(value),
  );
}

/** Links a saved search or directory result returned. What was asked for
 *  (the query, the lookup's input, a page read earlier) is not a result. */
function resultLinks(phases: Phase[]): string[] {
  return phases.flatMap((phase) => {
    if (phase.kind === "search") return (phase.items ?? []).map((item) => item.url);
    if (isFesPhaseKind(phase.kind) && "fes" in phase) {
      return linkFields((phase.fes as { output?: unknown } | undefined)?.output);
    }
    return [];
  });
}

/** Links a form showed. Its answers arrive as a message that repeats the
 *  questions and the options picked, and those are the assistant's words. */
function formLinks(phases: Phase[]): Set<string> {
  const shown = phases.flatMap((phase) =>
    phase.kind === "question"
      ? (phase.questions ?? []).flatMap(({ header, prompt, options }) => [
          header ?? "",
          prompt,
          ...(options ?? []).map((option) => option.label),
        ])
      : [],
  );
  return new Set(shown.flatMap((text) => linksInText(text).map(withoutSentenceEnd)));
}

/* What the app puts in a message when the person quotes something: ">" before
   each line, and for a document a line with its name
   (apps/v2/lib/composer-ingest.ts). */
const DOCUMENT_NAME = /Selection from the document "|" \(document id: /;
const QUOTED_LINE = /^[^\S\r\u2028\u2029]*>/m;

/** The lines of a message the person wrote, without what they quoted. A
 *  document's name can take more than one line, so everything from the first
 *  of those lines to the last is left out. */
export function ownLines(message: string): string {
  const lines = message.split("\n");
  const first = lines.findIndex((line) => DOCUMENT_NAME.test(line));
  const last = lines.findLastIndex((line) => DOCUMENT_NAME.test(line));
  return lines
    .filter((line, at) => (at < first || at > last) && !QUOTED_LINE.test(line))
    .join("\n");
}

/** What the person typed into a form. The app saves it there apart from the
 *  options they picked, which are the assistant's words. */
function typedInForms(phases: Phase[]): string[] {
  return phases.flatMap((phase) =>
    phase.kind === "question" ? (phase.answers ?? []).flatMap(({ text }) => text ?? []) : [],
  );
}

const typedLinks = (text: string): string[] => linksInText(ownLines(text));

/** Every link in the chat that counts, oldest message first. */
function linksInChat(rows: Doc<"messages">[], ownSince: number): string[] {
  let shown = new Set<string>();
  return rows.flatMap((row) => {
    const isOwn = row.createdAt >= ownSince;
    if (row.role === "assistant") {
      const phases = row.phases ?? [];
      shown = formLinks(phases);
      return [...resultLinks(phases), ...(isOwn ? typedInForms(phases).flatMap(typedLinks) : [])];
    }
    // The answers to a form repeat its words. What was typed is on the form.
    if (!isOwn || row.approvalContinuation || row.typed === false) return [];
    const links = typedLinks(row.content);
    return row.typed ? links : links.filter((link) => !shown.has(withoutSentenceEnd(link)));
  });
}

/** Messages older than their chat were copied into it. A branch copies the
 *  person's own chat; a copy of someone's shared chat holds the other
 *  person's words. This is when the person's own words begin. */
export async function ownWordsSince(ctx: QueryCtx, thread: Doc<"threads">): Promise<number> {
  let first = thread;
  for (let hop = 0; first.branchedFromThreadId && hop < MAX_BRANCH_HOPS; hop += 1) {
    const source = await ctx.db.get(first.branchedFromThreadId);
    if (!source) break;
    first = source;
  }
  return first.createdAt;
}

/** Links in what the person saved for their chats: their preferences, this
 *  chat's agent and the skills they wrote. Only their own settings write
 *  these. A skill installed from the store is somebody else's words. */
async function savedLinks(ctx: QueryCtx, thread: Doc<"threads">, userId: string): Promise<string[]> {
  const [preferences, skills, agent] = await Promise.all([
    ctx.db
      .query("userPreferences")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique(),
    // Capped at 20 a person where they are added (customSkills.ts).
    ctx.db
      .query("customSkills")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect(),
    resolveAgentForUser(ctx, userId, thread.agentId),
  ]);
  return [preferences?.text, agent?.instructions, ...skills.map((skill) => skill.instructions)].flatMap(
    (text) => linksInText(text ?? ""),
  );
}

/** The links the reply being written may open, results from this same reply
 *  included. */
export const forReply = internalQuery({
  args: { assistantId: v.id("messages"), userId: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { assistantId, userId }): Promise<string[]> => {
    const reply = await ctx.db.get(assistantId);
    const thread = reply && (await ctx.db.get(reply.threadId));
    if (!thread || !(await canUseThread(ctx, thread, userId, "post"))) return [];
    const newest = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) =>
        q.eq("threadId", thread._id).lte("createdAt", reply.createdAt),
      )
      .order("desc")
      .take(MAX_MESSAGES);
    const inChat = linksInChat(newest.reverse(), await ownWordsSince(ctx, thread));
    // The chat's newest links come before saved text, which can hold thousands.
    const known = [...brandResourceUrls(), ...inChat.reverse(), ...(await savedLinks(ctx, thread, userId))];
    return [...new Set(known)].slice(0, MAX_LINKS);
  },
});
