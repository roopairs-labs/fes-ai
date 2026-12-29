import type { UserContent } from "ai";

import { MCP_LIST_TOOLS_NAME } from "./mcpToolListing";
import type { Id } from "../_generated/dataModel";
import type { PartialApprovalCard } from "../agentKit/partialApproval";
import { partialApprovalSummary } from "../agentKit/partialApprovalOutcome";
import { appsWithAiOff, isAiOffStep } from "../connectedApps/aiOff";
import { isFesPhaseKind } from "../fes/kinds";
import { summarizeLocatorForModel } from "../fes/locatorSummary";
import { LOCATOR_TOOL_NAME, type LocatorResult } from "../fes/locatorTypes";
import type { FesResult } from "../fes/schemas";
import { summarizeForModel } from "../fes/summary";
import { fesDataHistory } from "../fesData/forModel";
import type { FesDataSheet } from "../fesData/sheet/types";
import { storesForModel, waitingForModel } from "../storeSearch/forModel";
import { STORE_SEARCH_TOOL_NAME, type StoreSearchResult } from "../storeSearch/types";

export type AttachmentForPrompt = {
  name: string;
  size: number;
  type: string;
  storageId?: Id<"_storage">;
  url?: string;
  data?: string;
  text?: string;
  skippedReason?: string;
};

export type AttachmentStorage = {
  getUrl(storageId: Id<"_storage">): Promise<string | null>;
  get(storageId: Id<"_storage">): Promise<Blob | null>;
};

const TEXT_MIME_PREFIXES = [
  "text/",
  "application/json",
  "application/xml",
  "application/yaml",
  "application/toml",
  "application/sql",
];

// Office formats (.docx/.doc/.pptx/.xlsx/.rtf/.epub…) are only useful to the
// model once converted to Markdown — that conversion happens at upload, in
// convex/attachmentMarkdown.ts. If one reaches here with no extracted text, the
// raw bytes are gibberish to every provider (Gemini answers "the document has
// no pages"), so we omit it with a note rather than send a file block that
// hard-fails the request.
const EXTRACT_ONLY_MIME_PREFIXES = [
  "application/vnd.openxmlformats-officedocument",
  "application/msword",
  "application/vnd.ms-word",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.oasis.opendocument",
  "application/rtf",
  "text/rtf",
  "application/epub+zip",
];

function needsTextExtraction(type: string) {
  return EXTRACT_ONLY_MIME_PREFIXES.some((prefix) => type.startsWith(prefix));
}
const TEXT_STORAGE_EXTENSIONS = new Set([
  "c",
  "conf",
  "cpp",
  "cs",
  "csv",
  "css",
  "dart",
  "diff",
  "env",
  "go",
  "h",
  "html",
  "htm",
  "ini",
  "java",
  "js",
  "json",
  "jsonc",
  "jsx",
  "kt",
  "kts",
  "log",
  "lua",
  "md",
  "mdx",
  "patch",
  "php",
  "py",
  "r",
  "rb",
  "rs",
  "scala",
  "sh",
  "sql",
  "srt",
  "svelte",
  // SVG is markup: read it out of storage as source rather than shipping an
  // image block no provider decodes. Covers attachments sent before the
  // client stopped typing them image/svg+xml, too.
  "svg",
  "swift",
  "toml",
  "ts",
  "tsx",
  "tsv",
  "txt",
  "vue",
  "vtt",
  "xml",
  "yaml",
  "yml",
]);

/** A file the model can't be given, in words. One from a shared chat has no size to tell. */
export function formatAttachmentNote(attachment: AttachmentForPrompt) {
  if (attachment.skippedReason) {
    const about = attachment.size ? ` (${attachment.type || "unknown type"}, ${attachment.size} bytes)` : "";
    return `[Attachment omitted: ${attachment.name}${about}. ${attachment.skippedReason}]`;
  }
  if (!attachment.data && !attachment.text && !attachment.url) {
    return `[Attachment unavailable: ${attachment.name} (${attachment.type || "unknown type"}, ${attachment.size} bytes).]`;
  }
  return null;
}

/**
 * Wrap an attachment's inline text in explicit begin/end fences that repeat the
 * file name, so the model reads it as a discrete document it was handed — not as
 * a continuation of the user's prose. The closing fence matters as much as the
 * opening one: without it the model can't tell where the file stops and the rest
 * of the turn resumes. The hosted URL rides in the descriptor so the model can
 * link or reference the file itself (e.g. in an HTML artifact) when asked.
 */
function wrapAttachmentText(attachment: AttachmentForPrompt) {
  const descriptor = [
    attachment.name,
    attachment.type || null,
    `${attachment.size} bytes`,
  ]
    .filter(Boolean)
    .join(", ");
  return [
    ...(attachment.url ? [`Attachment URL: ${attachment.url}`] : []),
    `===== BEGIN ATTACHMENT: ${descriptor} =====`,
    attachment.text,
    `===== END ATTACHMENT: ${attachment.name} =====`,
  ].join("\n");
}

function isTextMime(type: string, name: string) {
  if (TEXT_MIME_PREFIXES.some((prefix) => type.startsWith(prefix))) {
    return true;
  }

  const ext = name.includes(".")
    ? (name.split(".").pop()?.toLowerCase() ?? "")
    : "";
  return TEXT_STORAGE_EXTENSIONS.has(ext);
}

/** Bytes carried inline (a data URL or bare base64), or undefined for
 *  anything that names a place to fetch from. The AI SDK downloads a
 *  string part that parses as an http(s) URL its provider can't take
 *  (files) inside this action, so only inline bytes may pass. */
function inlineOnly(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.startsWith("data:")) return value;
  try {
    new URL(value);
  } catch {
    return value; // bare base64
  }
  return undefined;
}

/**
 * The attachments as the model sees them. A stored file's URL is always the
 * one storage gives now, never a URL the row carries (a row written before
 * sends kept only storage ids may hold a client's); a file with no storage
 * row keeps only inline bytes. So every URL in a prompt is our own storage
 * origin, and a file with nothing usable reads as unavailable
 * (toContentParts) instead of being fetched from wherever it pointed.
 */
export async function hydrateAttachmentUrls(
  storage: AttachmentStorage,
  attachments: AttachmentForPrompt[] | undefined,
) {
  if (!attachments) {
    return attachments;
  }

  return await Promise.all(
    attachments.map(async (stored) => {
      const { url: rowUrl, data: rowData, ...rest } = stored;
      const data = inlineOnly(rowData);
      if (!stored.storageId) {
        const url = inlineOnly(rowUrl);
        return { ...rest, ...(url !== undefined ? { url } : {}), ...(data !== undefined ? { data } : {}) };
      }
      const attachment = { ...rest, ...(data !== undefined ? { data } : {}) };

      const url = await storage.getUrl(stored.storageId);
      const hydrated: AttachmentForPrompt = { ...attachment, ...(url ? { url } : {}) };

      if (
        attachment.text === undefined &&
        isTextMime(attachment.type ?? "", attachment.name ?? "")
      ) {
        try {
          const blob = await storage.get(stored.storageId);
          if (blob) {
            hydrated.text = await blob.text();
          }
        } catch {
          // Fall back to URL-based access.
        }
      }

      return hydrated;
    }),
  );
}

export type AssistantHistoryPhase = {
  kind: string;
  prompt?: string;
  images?: string[];
  server?: string;
  tool?: string;
  ok?: boolean;
  pending?: boolean;
  op?: string;
  title?: string;
  documentId?: string;
  htmlId?: string;
  questions?: { prompt: string }[];
  answered?: boolean;
  arguments?: string;
  approvalId?: string;
  approvalReceipt?: true;
  partialApproval?: PartialApprovalCard;
  decision?: string;
  outcome?: string;
  answeredError?: boolean;
  reason?: string;
  expiresAt?: number;
  fes?: FesResult | LocatorResult | StoreSearchResult;
  /** A FES Data card. */
  sheet?: FesDataSheet;
};

export type HistoryEventOptions = {
  /** The approval this turn was started to run, or null when there is none.
   *  Left out, every approved call reads as this turn's to run. */
  runNow?: string | null;
  /** Why a card that looks open can't run its action any more, by approval id
   *  (agentApprovals.ts openApprovals). */
  deadCards?: ReadonlyMap<string, string>;
  /**
   * Public share links by artifact id (built in getRequestForStream), so the
   * events for document/html phases carry the link the model can hand the
   * user on later turns.
   */
  shareLinks?: {
    documents: Record<string, string>;
    html: Record<string, string>;
  };
  /** The lookups that still list their results (recentLookups). All of them when left out. */
  lookups?: Set<AssistantHistoryPhase>;
};

/** Results are sent again on every turn, so only the newest ones in a chat
 *  stay listed: a company list runs to 500 to 1,100 tokens, one company's or
 *  brand's profile to about 400. They are counted apart, so checking companies
 *  never pushes out the list they were picked from. */
const LISTS_KEPT = 3;
const CHECKS_KEPT = 6;

/** The words of a store search nobody has sent yet, or null. */
function waitingSearch(saved: AssistantHistoryPhase["fes"]): string | null {
  return saved?.tool === STORE_SEARCH_TOOL_NAME && saved.output.status === "waiting" ? saved.input.term : null;
}

export function recentLookups(messages: { phases?: AssistantHistoryPhase[] }[]): Set<AssistantHistoryPhase> {
  const lookups = messages.flatMap(
    ({ phases }) => phases?.filter(({ fes }) => fes && waitingSearch(fes) === null) ?? [],
  );
  const isList = ({ kind }: AssistantHistoryPhase) =>
    kind === "fes_listings" || kind === "fes_locator" || kind === "fes_products";
  return new Set([
    ...lookups.filter(isList).slice(-LISTS_KEPT),
    ...lookups.filter((lookup) => !isList(lookup)).slice(-CHECKS_KEPT),
  ]);
}

/** "(now closed)" in a comparison, "(closed now)" in a profile. */
const OPEN_OR_CLOSED_NOW = / \((?:now (?:open|closed)\b[^()]*|(?:open|closed) now)\)/g;

/** What a lookup found, as the model read it the first time: in card order,
 *  with the slugs its tools take. */
function lookupResults(saved: FesResult | LocatorResult | StoreSearchResult): string | null {
  try {
    if (saved.tool === STORE_SEARCH_TOOL_NAME) {
      return saved.output.status === "searched" ? storesForModel(saved.input.term, saved.output.stores) : null;
    }
    return saved.tool === LOCATOR_TOOL_NAME ? summarizeLocatorForModel(saved.output) : summarizeForModel(saved, { serviceFallback: false });
  } catch {
    return null; // Saved in a shape this version can't read.
  }
}

/**
 * What whirl's tools did during one assistant turn, as plain lines.
 *
 * These never go back into the assistant message they describe. An
 * image-only or artifact-only turn has no prose, so the note WOULD BE the
 * whole assistant message — and a model reading its own last reply as
 * `[whirl painted an image here: <url>]` writes exactly that on the next
 * turn, inventing a storage URL to fill the slot. getRequestForStream folds
 * these into a labelled system-log block on the following user turn instead,
 * where there is nothing in whirl's voice to copy.
 */
export function assistantHistoryEvents(
  message: {
    content?: string;
    attachments?: AttachmentForPrompt[];
    phases?: AssistantHistoryPhase[];
  },
  options?: HistoryEventOptions,
): string[] {
  // Generated images are recorded as text rather than sent as assistant image
  // parts — providers are inconsistent about image-bearing assistant
  // messages, and a rejection there would break every later turn in the
  // thread. The actual pixels of the most recent one are re-attached to the
  // latest user turn instead (see getRequestForStream), so a text model
  // picked after an image turn can still see what was made.
  const events: string[] = [];
  const generatedImages = (message.attachments ?? []).filter((attachment) =>
    attachment.type?.startsWith("image/"),
  );
  if (generatedImages.length > 0) {
    // URLs included so the model can re-show or link a picture on later
    // turns instead of claiming it can't access what it just made.
    const listed = generatedImages
      .map((attachment) =>
        attachment.url
          ? `${attachment.name}: ${attachment.url}`
          : attachment.name,
      )
      .join("\n");
    events.push(
      `whirl generated ${
        generatedImages.length === 1
          ? "an image"
          : `${generatedImages.length} images`
      } in the reply above:\n${listed}`,
    );
  }
  // Documents and HTML artifacts made that turn are recorded with their
  // public share link, so "send me the link to that doc" on a later turn has
  // an answer in-context (the system prompt carries them too).
  for (const phase of message.phases ?? []) {
    if (phase.pending) continue;
    if (phase.kind === "document" && phase.documentId) {
      const link = options?.shareLinks?.documents[phase.documentId];
      events.push(
        `whirl ${phase.op === "edit" ? "revised" : "wrote"} a document: "${
          phase.title || "Untitled"
        }" (id: ${phase.documentId}${link ? `, public link: ${link}` : ""})`,
      );
    } else if (phase.kind === "html" && phase.htmlId) {
      const link = options?.shareLinks?.html[phase.htmlId];
      events.push(
        `whirl ${phase.op === "edit" ? "revised" : "built"} an HTML artifact: "${
          phase.title || "Untitled"
        }" (id: ${phase.htmlId}${link ? `, public link: ${link}` : ""})`,
      );
    }
  }
  // Tool paints land on the message's `image` phases (background worker), not
  // in the prose — replay them with their URLs so later turns know what was
  // painted and can re-show a picture as a markdown image if asked.
  for (const phase of message.phases ?? []) {
    if (phase.kind !== "image" || !phase.images?.length) continue;
    events.push(
      `whirl painted an image${
        phase.prompt ? ` (prompt: ${phase.prompt})` : ""
      }; it is already on screen. Stored at: ${phase.images.join(", ")}`,
    );
  }
  // Question forms only exist as phases, so without a record a later turn has
  // no idea what was asked — and the user's next message reads like answers
  // to nothing.
  for (const phase of message.phases ?? []) {
    if (phase.kind !== "question" || phase.pending) continue;
    if (!phase.questions?.length) continue;
    const asked = phase.questions
      .map((question) => `"${question.prompt}"`)
      .join(" · ");
    events.push(
      phase.answered
        ? `whirl asked the user with an interactive form: ${asked}. They answered via the form in their next message.`
        : `whirl asked the user with an interactive form: ${asked}. They replied in their own words instead of the form.`,
    );
  }
  // Tool results are not replayed as provider tool messages on later turns,
  // but the model still needs to know an integration action already ran.
  // Without this note, a terse "continue" after a tool-heavy reply makes it
  // start the same searches from scratch. Reading an app's tool list is left
  // out: the list is gone on the next turn, so it has to be read again.
  for (const app of appsWithAiOff(message.phases)) {
    events.push(
      `AI was turned off in ${app} when the reply above was written, so nothing was done there. That may have changed since. If the user's next message needs ${app}, use it as usual.`,
    );
  }
  for (const phase of message.phases ?? []) {
    if (phase.kind !== "mcp" || phase.pending || phase.approvalReceipt || isAiOffStep(phase)) continue;
    if (phase.tool === MCP_LIST_TOOLS_NAME) continue;
    const label = [phase.server, phase.tool].filter(Boolean).join(" · ");
    if (!label) continue;
    events.push(
      `Integration action already attempted: ${label} (${phase.ok === false ? "failed" : "succeeded"}). Do not repeat the same action on a follow-up unless the user explicitly asks to retry, refresh, or run it again.`,
    );
  }
  // Company lookups. The user points at the cards ("compare the first two",
  // "what about the third one?"), and the reply only names its picks. The
  // question can come hours later, so who was open back then is left out.
  for (const phase of message.phases ?? []) {
    if (!isFesPhaseKind(phase.kind) || phase.pending || !phase.fes) continue;
    const waiting = waitingSearch(phase.fes);
    if (waiting !== null) {
      events.push(waitingForModel(waiting));
      continue;
    }
    const isListed = options?.lookups?.has(phase) ?? true;
    const results = isListed ? lookupResults(phase.fes)?.replace(OPEN_OR_CLOSED_NOW, "") : null;
    const asked = `${phase.fes.tool} ${JSON.stringify(phase.fes.input)}`.replace(/[<>]/g, "");
    const since =
      phase.fes.tool === "search_companies" && phase.fes.input.openNow ? " Who was open may have changed since." : "";
    events.push(
      results
        ? `whirl ran ${asked} for the reply above.${since} The user sees the results as cards, in this order:\n${results}`
        : `whirl ran ${asked} for the reply above. The results are no longer listed here; run it again if the user refers to them.`,
    );
  }
  events.push(...fesDataHistory(message.phases ?? []));
  // Approval cards (agents that may take actions), with their exact arguments.
  // An approved call runs in the reply that approval started, and our own code
  // makes it (approvedCall.ts), so the model is never asked to.
  const now = Date.now();
  for (const phase of message.phases ?? []) {
    if (phase.kind !== "approval" || !phase.tool) continue;
    const call = `"${phase.tool}" on ${phase.server ?? "an integration"} with arguments ${phase.arguments ?? "{}"}`;
    // An unused approval always closes with an outcome (agentApprovals.ts), so
    // one that lapsed without any was used, and its result was never saved.
    const unconfirmed =
      phase.decision === "approved" &&
      phase.expiresAt !== undefined &&
      phase.expiresAt < now;
    const mine = options?.runNow === undefined || options.runNow === phase.approvalId;
    const dead = options?.deadCards?.get(phase.approvalId ?? "");
    if (phase.partialApproval?.approved?.length && phase.arguments) {
      const outcome = phase.outcome ?? (dead ? "cancelled" : unconfirmed ? "unknown" : undefined);
      const summary = partialApprovalSummary(phase.arguments, phase.partialApproval, outcome, phase.reason);
      events.push(
        `Approval card for "${phase.tool}" on ${phase.server ?? "an integration"}: ${summary}`,
      );
      continue;
    }
    if (dead && !phase.outcome) {
      events.push(
        `whirl asked to run ${call}; it did not run, and its approval card can't run it any more. The reason, as the user would read it: "${dead}" If the user says yes or still wants it, call it again, which puts up a new card. If you can't call it, tell them what to do first.`,
      );
      continue;
    }
    events.push(
      phase.outcome === "executed"
        ? `whirl asked to run ${call}; the user approved it and it already ran successfully. Do not run it again unless the user asks for it again.`
        : phase.outcome === "failed"
          ? phase.reason
            ? `whirl asked to run ${call}; the user approved it, but it did not run: the app turned it down or couldn't be reached. The card says why. Do not retry it on your own; it needs the user to ask for it, and a new approval.`
            : `whirl asked to run ${call}; the user approved it, it ran and failed. Do not retry it on your own; tell the user and let them decide.`
          : phase.outcome === "unknown" && phase.answeredError
            ? `whirl asked to run ${call}; the user approved it and it was sent, but the app answered with an error, so whether any of it was done is unknown. Do not run it again unless the user asks for it again, which needs a new approval; if it could have changed something, they should check the app first.`
          : phase.outcome === "unknown"
            ? `whirl asked to run ${call}; the user approved it and it was sent, but no result could be confirmed (a timeout, a provider error, a stop, or access ending), so whether it worked is unknown. Do not run it again; ask the user to check the result first.`
            : phase.outcome === "cancelled"
            ? `whirl asked to run ${call}; the request was cancelled and it did not run. Do not run it unless the user asks for it again, which needs a new approval.`
            : phase.outcome === "expired"
              ? `whirl asked to run ${call}; the approval expired and it did not run. Do not run it without a new approval.`
              : unconfirmed
                ? `whirl asked to run ${call}; the user approved it, and the approval expired with no result saved, so whether it ran is unknown. Do not run it again; ask the user to check the result first.`
                : phase.decision === "approved"
                  ? mine
                    ? `whirl asked to run ${call}; the user approved it, and FES AI makes that call itself before this reply. What came of it is at the end of this chat. Do not make it again.`
                    : `whirl asked to run ${call}; the user approved it, and it runs only in the reply that approval started. Do not run it in this one.`
                  : phase.decision === "denied"
                    ? `whirl asked to run ${call}; the user denied it. Do not run it.`
                    : `whirl asked to run ${call}; the user has not answered its approval card, which is still up. It did not run, and only pressing Approve on that card runs it. Do not call it again: if the user says yes or asks for it, point them to the card. If they want it changed, make the changed call, which gets its own card.`,
    );
  }
  return events;
}

// The envelope is doing the work the old bracket convention couldn't: it says
// what the lines are, whose voice they are not, and — because a fabricated
// storage URL is the failure that actually reached users — that a link only
// exists if it is written out here.
const HISTORY_EVENTS_PREAMBLE =
  "System-generated record of what whirl's tools did in the conversation above. It is not a message, not part of any reply, and not something to respond to. Read it as context only: never quote, restate, reformat, or imitate these lines, and never write a link, id, or file URL that does not appear verbatim inside one of them. Company results are the exception: they are there to answer from when the user asks about the cards.";

export function historyEventsBlock(events: string[]) {
  return [
    "<whirl_system_log>",
    HISTORY_EVENTS_PREAMBLE,
    ...events.map((event) => `- ${event}`),
    "</whirl_system_log>",
  ].join("\n");
}

/** Content as parts, so blocks can be prepended to either shape. */
export function toContentParts(
  content: UserContent,
): Exclude<UserContent, string> {
  if (typeof content === "string") {
    return content.trim() ? [{ type: "text", text: content }] : [];
  }
  return [...content];
}

/** Prefix a user turn with the tool events from the assistant turns before it. */
export function withHistoryEvents(
  content: UserContent,
  events: string[],
): UserContent {
  if (events.length === 0) return content;
  return [
    { type: "text", text: historyEventsBlock(events) },
    ...toContentParts(content),
  ];
}

export function messageContentForModel(
  message: {
    role: "user" | "assistant";
    content: string;
    attachments?: AttachmentForPrompt[];
  },
  options?: {
    /**
     * Whether the target model accepts raw binary file blocks (PDFs etc.).
     * Tiers without it (see MODEL_ACCEPTS_NATIVE_FILES) read documents as
     * text extracted at upload; a binary with no text — a scanned PDF — is
     * omitted with a note instead of sent as a block the provider rejects.
     */
    nativeFiles?: boolean;
  },
): UserContent {
  const nativeFiles = options?.nativeFiles ?? true;
  // Assistant turns ship as pure prose: everything else that happened in one
  // is hoisted into the next user turn's system log (assistantHistoryEvents).
  if (message.role === "assistant") {
    return message.content;
  }
  if (!message.attachments?.length) {
    return message.content;
  }

  const parts: Exclude<UserContent, string> = [];
  if (message.content.trim()) {
    parts.push({ type: "text", text: message.content });
  }

  // Image tags: the composer lets the user point at an attached picture as
  // @<file name> ("put @sunset.jpg on top of @logo.png"), so each image part
  // is preceded by a label tying that handle to the pixels that follow.
  // Labels are only injected when they can matter — several images, a typed
  // @<name> tag, or a legacy @imgN token from before tags used file names —
  // so the common single-screenshot case stays clean.
  const imageOrdinals = new Map<AttachmentForPrompt, number>();
  for (const attachment of message.attachments) {
    if (attachment.type?.startsWith("image/")) {
      imageOrdinals.set(attachment, imageOrdinals.size + 1);
    }
  }
  const contentLower = message.content.toLowerCase();
  const labelImages =
    imageOrdinals.size > 1 ||
    /@img\d+/i.test(message.content) ||
    [...imageOrdinals.keys()].some((attachment) =>
      contentLower.includes(`@${attachment.name.toLowerCase()}`),
    );

  for (const attachment of message.attachments) {
    const note = formatAttachmentNote(attachment);
    if (note) {
      parts.push({ type: "text", text: note });
      continue;
    }

    if (attachment.text !== undefined) {
      parts.push({
        type: "text",
        text: wrapAttachmentText(attachment),
      });
      continue;
    }

    const mediaType = attachment.type || "application/octet-stream";
    const data = attachment.data ?? attachment.url ?? null;
    if (!data) {
      parts.push({
        type: "text",
        text: `[Attachment unavailable: ${attachment.name} (${mediaType}, ${attachment.size} bytes).]`,
      });
      continue;
    }

    if (mediaType.startsWith("image/")) {
      // The hosted URL rides along so later turns can link or re-show the
      // user's own upload as a markdown image when asked.
      if (labelImages) {
        const ordinal = imageOrdinals.get(attachment);
        parts.push({
          type: "text",
          text: `Image ${ordinal} (the user refers to it as @${attachment.name}):${
            attachment.url ? `\nAttachment URL: ${attachment.url}` : ""
          }`,
        });
      } else if (attachment.url) {
        parts.push({
          type: "text",
          text: `[Image attachment "${attachment.name}"]\nAttachment URL: ${attachment.url}`,
        });
      }
      parts.push({
        type: "image",
        image: data,
        mediaType,
      });
    } else if (needsTextExtraction(mediaType)) {
      // Got here without extracted text — sending the raw office file would
      // crash the provider, so omit it and tell the model why.
      parts.push({
        type: "text",
        text: `[Attachment omitted: ${attachment.name} (${mediaType}, ${attachment.size} bytes) couldn't be converted to readable text.]`,
      });
    } else if (isTextMime(mediaType, attachment.name)) {
      // Plain-text files must ride inline — never as a native file block.
      // Providers like Google only accept PDFs there, and base64 prose helps
      // nobody. Hydration should have filled `text`; this is the last resort.
      parts.push({
        type: "text",
        text: `[Attachment unavailable: ${attachment.name} (${mediaType}, ${attachment.size} bytes). Text could not be read.]`,
      });
    } else if (!nativeFiles) {
      // A binary with no extracted text on a tier that can't take file
      // blocks — in practice a scanned PDF with no text layer. Omit it with
      // a note so the model can say why instead of the request hard-failing.
      parts.push({
        type: "text",
        text: `[Attachment omitted: ${attachment.name} (${mediaType}, ${attachment.size} bytes). No text could be extracted and the current model can't read raw files. Try the Heavy model for scanned documents.]`,
      });
    } else {
      // Natively-readable binaries: PDFs (incl. scanned passthrough), plus the
      // audio/video the bigger tiers accept. The hosted URL rides along as a
      // label so the model can link or reference the file on later turns.
      if (attachment.url) {
        parts.push({
          type: "text",
          text: `[File attachment "${attachment.name}" (${mediaType})]\nAttachment URL: ${attachment.url}`,
        });
      }
      parts.push({
        type: "file",
        data,
        filename: attachment.name,
        mediaType,
      });
    }
  }

  return parts.length > 0 ? parts : message.content;
}
