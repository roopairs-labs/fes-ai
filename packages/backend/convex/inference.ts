import { StreamIdValidator } from "@convex-dev/persistent-text-streaming";
import type { UserContent } from "ai";
import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import { recordContextForTurn } from "./appRecords/prompt";
import { personalUsageSource } from "./billing/usageFunding";
import { serverCapability } from "./integrationRegistry/serverIdentity";
import {
  markAttached,
  recordFileThreads,
  registerServerFiles,
  storeServerFile,
} from "./uploads/ownership";
import { hasFileOver } from "./uploads/storedSize";
import type { Doc, Id } from "./_generated/dataModel";
import { readDocumentBody, readHtmlBody } from "./artifactContent";
import { cardKeyArgs, isWaitingCard, PAINT_CHECK_MS } from "./paintCard";
import { readCompactionSummary } from "./threadCompaction";
import {
  httpAction as publicHttpAction,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import {
  assistantHistoryEvents,
  type AttachmentForPrompt,
  historyEventsBlock,
  hydrateAttachmentUrls,
  messageContentForModel,
  recentLookups,
  toContentParts,
  withHistoryEvents,
  type AttachmentStorage,
} from "./inference/attachments";
import {
  FREE_MAX_FILE_BYTES,
  MODEL_ACCEPTS_NATIVE_FILES,
  resolveModelKey,
} from "./inference/modelTiers";
import { readChatHistory, readUpTo, roomForChat, START_LEFT_OUT } from "./inference/chatHistory";
import { namesIntegration } from "./inference/namedIntegration";
import {
  handleStreamAssistant,
  streamAssistantOptionsResponse,
} from "./inference/retiredStream";
import {
  attemptStreamId,
  isCurrentAttempt,
  isOpenAttempt,
} from "./inference/replyAttempt";
import { withPraiseInPlainWords } from "./inference/fireTalk";
import { shownWeatherCards } from "./inference/shownWeather";
import { wholeText } from "./inference/wholeText";
import { drainQueuedMessages } from "./messageQueue";
import { readCustomModel, readTierOverride } from "./models";
import { DOCUMENT_CONTEXT_BUDGET, HTML_CONTEXT_BUDGET } from "./prompts";
import { documentShareLink, visualShareLink } from "./shareLinks";
import { quoteCopiedMessages } from "./sharing/sharedHistory";
import { composioStatus, isComposioReady } from "./connectors/state";
import { reviewedListing } from "./integrationListing";
import {
  findRuntimeCustomSkill,
  listRuntimeCustomSkills,
} from "./customSkills";
import { listRuntimeSkills } from "./runtimeSkills";
import { resolveAgentForUser } from "./agents";
import { approvalBindingProblem, openApprovals, ranActions } from "./agentApprovals";
import { mcpServerRevision } from "./agentKit/binding";
import {
  filterServersForAgent,
  filterSkillsForAgent,
  PLAIN_CHAT_APPROVAL_KEY,
} from "./agentKit/policy";
import { approvedInstruction } from "./agentKit/plainWords";
import type { ApprovedCall } from "./inference/approvedCall";
import {
  attachmentValidator,
  calcItemValidator,
  chartSpecValidator,
  messageStatusValidator,
  phaseValidator,
  questionSpecValidator,
  searchSourceValidator,
  settledPhases,
  stepEndValidator,
  weatherDayValidator,
  weatherHourValidator,
} from "./validators";
import { httpAction, isStillAllowed } from "./membership/guard";
import { isTurnedOff } from "./workspaceModules";

const SUPERMEMORY_ATTACHMENT_TEXT_BUDGET = 12_000;

function messageTextForSupermemory(message: {
  content: string;
  attachments?: AttachmentForPrompt[];
}) {
  const parts: string[] = [];
  const content = message.content.trim();
  if (content) parts.push(content);

  let budget = SUPERMEMORY_ATTACHMENT_TEXT_BUDGET;
  for (const attachment of message.attachments ?? []) {
    const text = attachment.text?.trim();
    if (!text || budget <= 0) continue;
    const body =
      text.length > budget ? `${wholeText(text.slice(0, budget))}\n[truncated]` : text;
    parts.push(`Attachment: ${attachment.name}\n${body}`);
    budget -= Math.min(text.length, budget);
  }

  return parts.join("\n\n");
}

/** Whether we wrote this message, after an approval. Once the person edits it,
 *  the words are theirs. */
function isOurApprovalLine(message: Pick<Doc<"messages">, "approvalContinuation" | "createdAt" | "updatedAt">) {
  return message.approvalContinuation !== undefined && message.updatedAt === message.createdAt;
}

/** The prompt shows documents and pages until its budget runs out. */
const changedLastFirst = (a: { updatedAt: number }, b: { updatedAt: number }) =>
  b.updatedAt - a.updatedAt;

export const getRequestForStream = internalQuery({
  args: {
    streamId: StreamIdValidator,
    // Captured by the (authenticated) mutation that scheduled this turn —
    // the scheduled action calling in has no ctx.auth of its own.
    userId: v.string(),
    userName: v.optional(v.string()),
    // For a free plan: files over its cap read as a note. The plan is only
    // known after this first runs (inference/stream.ts).
    freePlan: v.optional(v.boolean()),
    // How much of the chat to send, when the model that runs isn't the one
    // picked (inference/chatHistory.ts). Known at the same late point.
    room: v.optional(v.number()),
  },
  handler: async (ctx, { streamId, userId, userName, freePlan, room: roomToUse }) => {
    const assistant = await ctx.db
      .query("messages")
      .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
      .first();

    if (!assistant || assistant.userId !== userId) {
      throw new Error("Stream not found");
    }

    const thread = await ctx.db.get(assistant.threadId);
    if (!thread) {
      throw new Error("Thread not found");
    }

    let compactionBoundaryCreatedAt = 0;
    if (thread.compactionBoundary) {
      const boundaryMessage = await ctx.db.get(thread.compactionBoundary);
      if (boundaryMessage) {
        compactionBoundaryCreatedAt = boundaryMessage.createdAt;
      }
    }

    const requestModelKey = resolveModelKey(assistant.model ?? "Auto");
    const custom = await readCustomModel(ctx.db, assistant.model);
    const override = await readTierOverride(ctx.db, requestModelKey);
    const room = roomToUse ?? roomForChat(requestModelKey, { custom, override });
    const { messages, startLeftOut } = await readChatHistory(ctx, {
      threadId: assistant.threadId,
      after: compactionBoundaryCreatedAt,
      before: assistant.createdAt,
      room,
      ...(freePlan ? { maxFileBytes: FREE_MAX_FILE_BYTES } : {}),
    });

    // These reads are independent once the thread history is loaded. Launch
    // them together so request setup pays for one database round-trip window
    // instead of serially waiting on settings, integrations, skills, and
    // artifacts.
    const [
      preferences,
      userContext,
      memorySettings,
      mcpServerRows,
      runtimeSkills,
      customSkills,
      threadDocumentRows,
      threadHtmlArtifactRows,
      integrationsOff,
    ] = await Promise.all([
      ctx.db
        .query("userPreferences")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .unique(),
      ctx.db
        .query("userContext")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .unique(),
      // Memory is still user-controlled from settings, but Supermemory now
      // owns retrieval and extraction in the action layer.
      ctx.db
        .query("memorySettings")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .unique(),
      ctx.db
        .query("mcpServers")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      listRuntimeSkills(ctx, userId),
      listRuntimeCustomSkills(ctx, userId),
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q) => q.eq("threadId", assistant.threadId))
        .order("desc")
        .take(50),
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q) => q.eq("threadId", assistant.threadId))
        .order("desc")
        .take(50),
      isTurnedOff(ctx, userId, "integrations"),
    ]);

    // MCP servers (paid-only): the user's enabled remote servers, with their
    // header ciphertext. The stream action hands the model just each server's
    // name + description and lets it discover tools on demand — this query
    // stays free of Autumn calls and never decrypts, mirroring how memories
    // are surfaced. Store-installed servers borrow their store listing's
    // description so the prompt can say what the integration is for;
    // hand-added servers go in by name alone.
    // Integrations the user has @mentioned anywhere in this thread (well,
    // the post-compaction history). A mention persists: once tagged, the
    // integration's toolset stays preloaded on every later turn instead of
    // waiting on lazy discovery. It's a suggestion, never a scope — untagged
    // integrations remain available through the gateway tools.
    // The agent this chat runs as, if any (convex/agents.ts). Resolved per
    // turn with the owner check, so a deleted agent simply stops applying.
    // Its integration and skill grants narrow what the turn can reach.
    const agent = await resolveAgentForUser(ctx, userId, thread.agentId);
    // A turn that continues an approved action (agentApprovals.ts) gets
    // integrations in two cases:
    // - Its approval is live: this is the stream it started, and the chat's
    //   agent (or having none) and the integration are as they were. The id
    //   rides along so the gate can use it in this turn and no other.
    // - Its approval closed unused, and this is a redone reply, not the one
    //   the approval started: nothing was sent. The same agent may ask again,
    //   and with no id every action raises a fresh card.
    // Otherwise the call may have run, or the chat changed under it, and the
    // turn gets no integrations at all.
    const latestUserMessage = messages.findLast(
      (message) => message.role === "user",
    );
    let integrationsAllowed = true;
    let approvalContinuation: Id<"agentApprovals"> | undefined;
    let approvedCall: ApprovedCall | undefined;
    if (latestUserMessage?.approvalContinuation) {
      const approvalId = latestUserMessage.approvalContinuation;
      const approval = await ctx.db.get(approvalId);
      const sameAgent =
        approval !== null &&
        approval.threadId === thread._id &&
        (agent?.key ?? PLAIN_CHAT_APPROVAL_KEY) === approval.agentKey;
      if (
        sameAgent &&
        approval.status === "approved" &&
        approval.continuationStreamId === streamId &&
        (await approvalBindingProblem(ctx, approval)) === null
      ) {
        approvalContinuation = approvalId;
        // Its name now: a plain chat's app may be renamed after the card went up.
        const server = approval.serverId ? await ctx.db.get(approval.serverId) : null;
        approvedCall = {
          approvalId,
          integration: server?.name ?? approval.integration,
          tool: approval.tool,
          arguments: approval.arguments,
          ...(approval.partialApproval ? { partialApproval: true } : {}),
        };
      }
      // Rows are deleted after a day; the card still says how it ended.
      const closedUnused = approval
        ? sameAgent &&
          approval.status === "revoked" &&
          approval.continuationStreamId !== streamId
        : messages.some((message) =>
            message.phases?.some(
              (phase) =>
                phase.kind === "approval" &&
                phase.approvalId === approvalId &&
                (phase.outcome === "cancelled" || phase.outcome === "expired"),
            ),
          );
      integrationsAllowed = approvalContinuation !== undefined || closedUnused;
    }
    const agentSkillNames = new Set(
      (agent?.skills ?? []).map((name) => name.trim().toLowerCase()),
    );

    const mentionedServerIds = new Set(
      messages
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          (message.integrations ?? []).map((m) => m.serverId),
        ),
    );
    const enabledServers = filterServersForAgent(
      integrationsAllowed && !integrationsOff ? mcpServerRows : [],
      agent,
    ).filter((row) => row.enabled);
    // Apps that Composio says need a new sign-in. The chat can't use them, but
    // it can offer to reconnect them.
    const signedOutServers = enabledServers
      .filter(({ composio }) => composio && composioStatus(composio) === "needs_reconnect")
      .map(({ _id, name }) => ({ id: _id, name }));
    // The latest message asks for an integration by tagging it or typing its name.
    const taggedNow = new Set(
      (latestUserMessage?.integrations ?? []).map((m) => m.serverId),
    );
    const latestWords =
      latestUserMessage && !isOurApprovalLine(latestUserMessage) ? latestUserMessage.content : "";
    const mcpServers = await Promise.all(
      enabledServers
        // Enabled only — and a Composio connector must also be connected
        // before the model may see it, mirroring how unconnected OAuth
        // servers drop out in the stream's config resolution.
        .filter(isComposioReady)
        .map(async (row) => {
          const listing = await reviewedListing(ctx, row.integrationId);
          const askedNow = taggedNow.has(row._id) || namesIntegration(latestWords, row.name);
          return {
            id: row._id,
            revision: await mcpServerRevision(row),
            capability: serverCapability({
              url: row.url,
              fromComposio: row.composio !== undefined,
              storeUrl: listing?.mcpUrl,
            }),
            ...(row.composio && "toolkit" in row.composio
              ? { preset: row.composio.toolkit.toLowerCase() }
              : {}),
            name: row.name,
            url: row.url,
            mentioned: mentionedServerIds.has(row._id) || askedNow,
            askedNow,
            description: listing?.description,
            // Store-configured lifecycle copy travels with the runtime config
            // and is snapshotted onto phases. Hand-added MCP servers simply
            // have no metadata and retain the generic fallback.
            tools: listing?.tools ?? [],
            authMode: row.authMode ?? "headers",
            composio: row.composio !== undefined,
            headers: (row.headers ?? []).map((h) => ({
              key: h.key,
              valueCipher: h.valueCipher,
            })),
            oauth: row.oauth
              ? {
                  clientId: row.oauth.clientId,
                  clientSecretCipher: row.oauth.clientSecretCipher,
                  tokenEndpoint: row.oauth.tokenEndpoint,
                  scope: row.oauth.scope,
                  resource: row.oauth.resource,
                  accessTokenCipher: row.oauth.accessTokenCipher,
                  refreshTokenCipher: row.oauth.refreshTokenCipher,
                  expiresAt: row.oauth.expiresAt,
                  connected: row.oauth.connected,
                }
              : undefined,
          };
        }),
    );

    // Installed skills: name + description
    // only — except @mentioned ones, whose full instructions ride along so
    // the stream can preload them into the prompt. Like integration mentions,
    // a tag anywhere in the (post-compaction) history persists for the whole
    // thread. Unmentioned skills stay lazy via the load_skill tool.
    const mentionedSkillInstallIds = new Set(
      messages
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          (message.skills ?? []).map((m) => m.installId),
        ),
    );
    const installedSkills = await Promise.all(
      filterSkillsForAgent(runtimeSkills, agent).map(async (skill) => {
        // An agent's own skills load up front, like an @mention.
        const mentioned =
          mentionedSkillInstallIds.has(skill.installId) ||
          agentSkillNames.has(skill.name.trim().toLowerCase());
        return {
          name: skill.name,
          description: skill.description,
          mentioned,
          ...(mentioned
            ? {
                instructions: (await ctx.db.get(skill.skillId))?.instructions,
              }
            : {}),
        };
      }),
    );
    // Custom skills (written by hand in settings) join the same list. They
    // aren't @mentionable, so they always stay lazy behind load_skill.
    installedSkills.push(
      ...(await Promise.all(
        filterSkillsForAgent(customSkills, agent).map(async (skill) => {
          // Except when an agent names one: then it loads up front too.
          const instructions = agent
            ? (await findRuntimeCustomSkill(ctx, userId, skill.name))
                ?.instructions
            : undefined;
          return {
            name: skill.name,
            description: skill.description,
            mentioned: instructions !== undefined,
            ...(instructions !== undefined ? { instructions } : {}),
          };
        }),
      )),
    );

    // Documents whirl has already authored in this thread, with their CURRENT
    // text, so editDocument can target one by id and copy exact anchors from
    // what's actually stored now (the fix for the old blind-edit failure storm).
    // Only finished docs — a doc still streaming this turn isn't editable yet.
    // Bounded by take(); prompt-side budgeting caps how much text is injected.
    // Bodies live in side rows now, so this is the one read path that still
    // pays for them — editDocument can't anchor on text it hasn't been shown.
    const readDocument = readUpTo(DOCUMENT_CONTEXT_BUDGET, (doc: Doc<"documents">) =>
      readDocumentBody(ctx, doc),
    );
    const threadDocuments = await Promise.all(
      threadDocumentRows
        .filter((doc) => doc.status !== "streaming")
        .sort(changedLastFirst)
        .map(async (doc) => ({
          id: doc._id,
          title: doc.title,
          content: await readDocument(doc),
          format: doc.format ?? "markdown",
          ...(doc.fileName ? { fileName: doc.fileName } : {}),
          ...(doc.language ? { language: doc.language } : {}),
          ...(doc.shortId ? { link: documentShareLink(doc.shortId) } : {}),
          ...(doc.fromSharedChat ? { fromSharedChat: true } : {}),
        })),
    );

    // HTML artifacts (paid-only) whirl has finished in this thread, with their
    // CURRENT html, so editHtml can target one by id and copy exact anchors.
    // Only completed ones — a viz still streaming or a page still generating
    // this turn isn't editable yet. Budgeted prompt-side like documents.
    const readHtml = readUpTo(HTML_CONTEXT_BUDGET, (row: Doc<"htmlArtifacts">) =>
      readHtmlBody(ctx, row),
    );
    const threadHtmlArtifacts = await Promise.all(
      threadHtmlArtifactRows
        .filter((row) => row.status === "complete")
        .sort(changedLastFirst)
        .map(async (row) => ({
          id: row._id,
          title: row.title,
          mode: row.kind,
          runtime: row.runtime ?? ("html" as const),
          content: await readHtml(row),
          ...((row.bindings?.length ?? 0) > 0
            ? { bindings: (row.bindings ?? []).map((b) => b.id) }
            : {}),
          // A react artifact that reads live data is withheld from public
          // share links, so it must not be offered one here either.
          ...(row.shortId && (row.bindings?.length ?? 0) === 0
            ? { link: visualShareLink(row.shortId) }
            : {}),
          ...(row.fromSharedChat ? { fromSharedChat: true } : {}),
        })),
    );

    // id → public share link, for the history breadcrumbs on artifact
    // phases (messageContentForModel) — so the model can hand the user a
    // link to anything it made earlier in the thread.
    const shareLinks = {
      documents: Object.fromEntries(
        threadDocuments
          .filter((doc) => doc.link)
          .map((doc) => [doc.id as string, doc.link as string]),
      ),
      html: Object.fromEntries(
        threadHtmlArtifacts
          .filter((row) => row.link)
          .map((row) => [row.id as string, row.link as string]),
      ),
    };


    const attachmentStorage = ctx.storage as unknown as AttachmentStorage;
    const history = messages.map(async (message) => ({
      ...message,
      attachments: await hydrateAttachmentUrls(attachmentStorage, message.attachments),
    }));

    const hydratedHistory = await Promise.all(history);
    // Tiers without native file input (kimi, nano) read documents as text
    // extracted at upload; binaries with none (scanned PDFs) get omitted with
    // a note instead of a file block the provider would reject. A custom
    // catalog model or an admin tier override answers from its detected
    // capabilities instead.
    const nativeFiles =
      (custom ?? override)?.capabilities.files ??
      MODEL_ACCEPTS_NATIVE_FILES[requestModelKey];
    // Assistant turns go in as prose and nothing else. What their tools did
    // rides ahead of the NEXT user turn in a <whirl_system_log> block instead
    // — because a turn that only painted a picture has no prose, so the old
    // in-message breadcrumb was the entire assistant message, and the model
    // dutifully wrote another one (fabricated storage URL and all) the next
    // time it was asked for an image. An assistant message with nothing left
    // in it is dropped rather than sent empty.
    const modelMessages: {
      role: "user" | "assistant";
      content: UserContent;
    }[] = [];
    const pushUserContent = (content: UserContent) => {
      // Dropping the note-only assistant turns can leave two user turns
      // adjacent; merge them so every provider sees a clean alternation.
      const previous = modelMessages[modelMessages.length - 1];
      if (previous?.role === "user") {
        previous.content = [
          ...toContentParts(previous.content),
          ...toContentParts(content),
        ];
        return;
      }
      modelMessages.push({ role: "user", content });
    };

    if (startLeftOut) pushUserContent(START_LEFT_OUT);
    const lookups = recentLookups(hydratedHistory);
    const open = await openApprovals(ctx, thread._id, (messages[0] ?? assistant).createdAt);
    const cards = { runNow: approvalContinuation ?? null, deadCards: open.dead };
    let pendingEvents = assistantHistoryEvents({ phases: open.leftOut }, cards);
    const approvalCards = new Map(
      [...open.leftOut, ...messages.flatMap(({ phases }) => phases ?? [])].flatMap((phase) =>
        phase.kind === "approval" && phase.approvalId ? [[phase.approvalId, phase] as const] : [],
      ),
    );
    // The chat shows an approval in plain words. The model needs the exact call.
    const modelHistory = hydratedHistory.map((message) => {
      const card = isOurApprovalLine(message) && approvalCards.get(message.approvalContinuation!);
      return card ? {
        ...message,
        content: card.partialApproval
          ? "Approved selected fields only. Read the saved approval outcome; do not make the call yourself."
          : approvedInstruction(card),
      } : message;
    });
    for (const message of quoteCopiedMessages(withPraiseInPlainWords(modelHistory), { shareLinks, answering: true })) {
      if (message.role === "assistant") {
        pendingEvents.push(
          ...assistantHistoryEvents(message, { shareLinks, lookups, ...cards }),
        );
        const prose = message.content.trim();
        // A failed reply's text is our error, not something the model said.
        if (prose && message.status !== "error") {
          modelMessages.push({ role: "assistant", content: prose });
        }
        continue;
      }
      pushUserContent(
        withHistoryEvents(
          messageContentForModel(message, { nativeFiles }),
          pendingEvents,
        ),
      );
      pendingEvents = [];
    }
    // Trailing tool work with no user turn after it (a retry picking up where
    // the last assistant left off) still has to reach the model.
    if (pendingEvents.length > 0) {
      pushUserContent(historyEventsBlock(pendingEvents));
    }

    // Whether the user turn driving this response carried a non-image attachment
    // larger than the free-tier cap, used to enforce that cap server-side. Free
    // uploads are allowed up to FREE_MAX_FILE_BYTES; anything bigger is a paid
    // perk. Images are exempt — they're auto-compressed before upload, mirroring
    // the client gate in attachmentRejectionReason.
    const lastUserMessage = [...hydratedHistory]
      .reverse()
      .find((message) => message.role === "user");
    const hasOversizedAttachment = await hasFileOver(
      ctx,
      lastUserMessage?.attachments,
      FREE_MAX_FILE_BYTES,
    );
    const hasOversizedHistory = await hasFileOver(
      ctx,
      hydratedHistory.flatMap((message) =>
        message.role === "user" ? (message.attachments ?? []) : [],
      ),
      FREE_MAX_FILE_BYTES,
    );
    const latestUserText = lastUserMessage
      ? messageTextForSupermemory(lastUserMessage)
      : "";
    const latestMessageHasRuntimeMentions = Boolean(
      lastUserMessage?.integrations?.length || lastUserMessage?.skills?.length,
    );

    // Inputs for the Image tier. The driving user turn's raw text plus its
    // image attachments in stored order — that order IS the @imgN numbering
    // contract the composer showed the user — and the most recent generated
    // image in the visible history, which is the edit target on follow-ups.
    const latestUserImages = (lastUserMessage?.attachments ?? [])
      .filter(
        (attachment) =>
          attachment.type?.startsWith("image/") &&
          (attachment.storageId || attachment.url || attachment.data),
      )
      .map((attachment) => ({
        name: attachment.name,
        // The storage row is what the Images API path reads bytes from; the
        // URL is the fallback for attachments that predate it.
        storageId: attachment.storageId,
        url: attachment.url ?? attachment.data,
        type: attachment.type,
      }));
    let lastGeneratedImage: {
      name: string;
      url: string;
      type: string;
      storageId?: Id<"_storage">;
    } | null = null;
    for (let i = hydratedHistory.length - 1; i >= 0; i -= 1) {
      const message = hydratedHistory[i];
      if (message.role !== "assistant") continue;
      const image = [...(message.attachments ?? [])]
        .reverse()
        .find(
          (attachment) => attachment.type?.startsWith("image/") && attachment.url,
        );
      if (image?.url) {
        lastGeneratedImage = {
          name: image.name,
          url: image.url,
          type: image.type || "image/png",
          storageId: image.storageId,
        };
        break;
      }
    }

    // Vision handoff: assistant history only carries a system-log line for
    // generated images (see assistantHistoryEvents), so when the NEXT turn
    // runs a text model, re-attach the most recent generated image to the
    // latest user message — that's how "switch models and ask about the
    // image" works. Image turns skip this and feed the same image through the
    // Images API's input_references instead.
    if (lastGeneratedImage && (assistant.model ?? "Auto") !== "Image") {
      for (let i = modelMessages.length - 1; i >= 0; i -= 1) {
        if (modelMessages[i].role !== "user") continue;
        const parts = toContentParts(modelMessages[i].content);
        parts.push({
          type: "text",
          text: `(The image whirl generated earlier in this conversation, for reference: ${lastGeneratedImage.name}:)`,
        });
        parts.push({
          type: "image",
          image: lastGeneratedImage.url,
          mediaType: lastGeneratedImage.type,
        });
        modelMessages[i] = { role: "user", content: parts };
        break;
      }
    }

    return {
      assistantId: assistant._id,
      billingWorkspaceId: assistant.billingWorkspaceId,
      streamId,
      status: assistant.status,
      threadId: assistant.threadId,
      model: assistant.model ?? "Auto",
      ownKey: assistant.ownKey,
      movedTo: assistant.switched?.to,
      thinking: assistant.thinking ?? false,
      search: assistant.search ?? false,
      companyKey: assistant.companyKey,
      // Incognito turns still cost money (the user is billed normally), but the
      // conversation is never written to memory and never auto-compacts.
      incognito: thread.incognito ?? false,
      // The approval this turn continues, when it may still run (above).
      approvalContinuation,
      approvedCall,
      ranActions: ranActions(messages),
      shownWeather: shownWeatherCards(messages),
      hasOversizedAttachment,
      hasOversizedHistory,
      room,
      compactionSummary: await readCompactionSummary(ctx, thread),
      userPreferences: preferences?.text,
      userName,
      timeZone: userContext?.timeZone,
      locale: userContext?.locale,
      unitsSystem: userContext?.unitsSystem,
      latitude: userContext?.latitude,
      longitude: userContext?.longitude,
      place: userContext?.place,
      latestUserText,
      latestMessageHasRuntimeMentions,
      imageRequest: {
        prompt: lastUserMessage?.content ?? "",
        userImages: latestUserImages,
        lastGeneratedImage,
      },
      // Another person's question must not be saved as something the user said.
      memoryEnabled: (memorySettings?.enabled ?? true) && !lastUserMessage?.fromSharedChat,
      agent,
      appRecord: await recordContextForTurn(ctx, thread, userId, enabledServers, assistant.appRecordThreadId),
      mcpServers,
      signedOutServers,
      integrationsOff,
      installedSkills,
      threadDocuments,
      threadHtmlArtifacts,
      messages: modelMessages,
      // What the person wrote, oldest first, without files or tool results.
      // The line after an approval names a tool, and one called "Report smoke
      // in the kitchen" is no report of smoke.
      said: messages.flatMap((message) =>
        message.role === "user" ? [isOurApprovalLine(message) ? "Approved." : message.content] : [],
      ),
    };
  },
});

export const getAssistantStatus = internalQuery({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
  },
  handler: async (ctx, { assistantId, streamId }) => {
    const message = await ctx.db.get(assistantId);
    // Whatever ended the reply, to its turn that reads as stopped.
    if (!isOpenAttempt(message, streamId)) return "stopped";
    return message?.status ?? null;
  },
});

/** Moves a running reply to its next status. False, with nothing written, when
 *  Stop or Try again got there first. */
export const setAssistantStatus = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    status: messageStatusValidator,
    content: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { assistantId, streamId, status, content }) => {
    const reply = await ctx.db.get(assistantId);
    if (!isOpenAttempt(reply, streamId)) return false;
    const patch: Record<string, unknown> = {
      status,
      updatedAt: Date.now(),
    };
    if (content !== undefined) {
      patch.content = content;
    }
    // Entering a live status starts the watchdog's liveness clock; the stream
    // handler keeps it beating from there (recordAssistantHeartbeat).
    const live =
      status === "thinking" || status === "searching" || status === "streaming";
    if (live) {
      patch.heartbeatAt = Date.now();
    }
    await ctx.db.patch(assistantId, patch);

    // A settled reply is what a queued message has been waiting for. Same
    // transaction as the status, so nothing can slip in between.
    if (!live) {
      const assistant = await ctx.db.get(assistantId);
      if (assistant) await drainQueuedMessages(ctx, assistant.threadId);
    }
    return true;
  },
});

/** How many applied phase keys a message remembers for retry dedupe. */
const MAX_PHASE_KEYS = 200;

export const addAssistantPhase = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    phase: phaseValidator,
    /** The caller's retry key (e.g. the tool call id). A second call with
     *  the same key is a no-op, so a retried call can't duplicate a phase. */
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (ctx, { assistantId, streamId, phase, idempotencyKey }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;
    const keys = assistant.phaseKeys ?? [];
    if (idempotencyKey && keys.includes(idempotencyKey)) return;

    await ctx.db.patch(assistantId, {
      phases: [...(assistant.phases ?? []), phase],
      ...(idempotencyKey
        ? { phaseKeys: [...keys, idempotencyKey].slice(-MAX_PHASE_KEYS) }
        : {}),
      updatedAt: Date.now(),
    });
  },
});

// Appends a generated image to the assistant message it belongs to. The image
// lands as a regular attachment row (storageId-backed), so the existing
// hydration in listForThread delivers it to the client reactively — the
// skeleton in the bubble morphs into the real image the moment this commits.
export const attachGeneratedImage = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    attachment: attachmentValidator,
  },
  handler: async (ctx, { assistantId, streamId, attachment }) => {
    const assistant = await ctx.db.get(assistantId);
    // The reply was deleted, stopped or retried while the picture was painting.
    // Its file was stored with a pending row (storeGeneratedImage), so leaving
    // it unattached lets the orphan sweep delete it.
    if (!assistant || !isOpenAttempt(assistant, streamId)) return;

    // The picture belongs to the chat's owner from the moment it is
    // published, so no one else can ever claim its storage id. Kept from
    // here on, and recorded on this chat so a lock elsewhere keeps it.
    if (attachment.storageId) {
      const owner = await generatedImageOwner(ctx, assistant);
      await registerServerFiles(ctx, owner, [attachment.storageId], { attached: true });
      await markAttached(ctx, owner, [attachment.storageId]);
      await recordFileThreads(ctx, assistant.threadId, [attachment.storageId]);
    }
    await ctx.db.patch(assistantId, {
      attachments: [...(assistant.attachments ?? []), attachment],
      updatedAt: Date.now(),
    });
  },
});

/** Who a generated image belongs to: the chat's owner. */
async function generatedImageOwner(ctx: MutationCtx, assistant: Doc<"messages">) {
  const chat = await ctx.db.get(assistant.threadId);
  return chat?.userId ?? assistant.userId;
}

// Stores a painted image and its pending uploads row in one step, before the
// attachment is published (attachGeneratedImage), so the orphan sweep covers
// it even if the reply vanishes in between. Returns null, storing nothing,
// when the reply is already gone. Images up to INLINE_STORE_MAX_BYTES only;
// bigger ones go through adoptGeneratedImage.
export const storeGeneratedImage = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    bytes: v.bytes(),
    contentType: v.string(),
  },
  returns: v.union(v.id("_storage"), v.null()),
  handler: async (ctx, { assistantId, streamId, bytes, contentType }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant || !isOpenAttempt(assistant, streamId)) return null;
    const file = new Blob([bytes], contentType ? { type: contentType } : {});
    return await storeServerFile(ctx, await generatedImageOwner(ctx, assistant), file);
  },
});

// For an image too big to store in a mutation: the action stored it, and this
// writes its pending row right after. When the reply is already gone the
// file is deleted at once (its id was never published) and null comes back.
export const adoptGeneratedImage = internalMutation({
  args: { assistantId: v.id("messages"), streamId: attemptStreamId, storageId: v.id("_storage") },
  returns: v.union(v.id("_storage"), v.null()),
  handler: async (ctx, { assistantId, streamId, storageId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant || !isOpenAttempt(assistant, streamId)) {
      if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
      return null;
    }
    await registerServerFiles(ctx, await generatedImageOwner(ctx, assistant), [storageId], { attached: false });
    return storageId;
  },
});

// A message's usage cost is written by the usage ledger now (see
// convex/usageLedger.ts): the row that records the charge is the same row that
// puts the number on the message, so the two can't disagree about what a turn
// cost. Nothing calls a standalone add-cost mutation any more.

// Records the per-response stats shown under a message ("Show stats"): the
// output-token count (reasoning included) and how long the response took. Both
// are optional so a provider that omitted usage still settles the rest.
export const setAssistantStats = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    outputTokens: v.optional(v.number()),
    durationMs: v.optional(v.number()),
    // Full token accounting for the usage tab; same best-effort contract.
    inputTokens: v.optional(v.number()),
    cacheReadTokens: v.optional(v.number()),
    cacheWriteTokens: v.optional(v.number()),
    totalTokens: v.optional(v.number()),
    promptContentTokens: v.optional(v.number()),
    // Only for a reply that is never charged. A charge saves its own cost.
    usageCost: v.optional(v.number()),
    personalUsageSource: v.optional(personalUsageSource),
  },
  handler: async (
    ctx,
    {
      assistantId,
      streamId,
      outputTokens,
      durationMs,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      promptContentTokens,
      usageCost,
      personalUsageSource,
    },
  ) => {
    const reply = await ctx.db.get(assistantId);
    if (!reply || !isCurrentAttempt(reply, streamId)) return;
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    if (typeof outputTokens === "number") patch.outputTokens = outputTokens;
    if (typeof durationMs === "number") patch.durationMs = durationMs;
    if (typeof inputTokens === "number") patch.inputTokens = inputTokens;
    if (typeof cacheReadTokens === "number")
      patch.cacheReadTokens = cacheReadTokens;
    if (typeof cacheWriteTokens === "number")
      patch.cacheWriteTokens = cacheWriteTokens;
    if (typeof totalTokens === "number") patch.totalTokens = totalTokens;
    if (typeof promptContentTokens === "number")
      patch.promptContentTokens = promptContentTokens;
    if (typeof usageCost === "number")
      patch.usageCost = (reply.usageCost ?? 0) + usageCost;
    if (personalUsageSource) patch.personalUsageSource = personalUsageSource;
    await ctx.db.patch(assistantId, patch);
  },
});

export const finalizeLastPendingSearch = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    sources: v.number(),
    items: v.optional(v.array(searchSourceValidator)),
  },
  handler: async (ctx, { assistantId, streamId, sources, items }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "search" && phase.pending) {
        phases[i] = {
          kind: "search",
          sources,
          ...(items !== undefined ? { items } : {}),
          ...(phase.contentOffset !== undefined
            ? { contentOffset: phase.contentOffset }
            : {}),
          ...(phase.query !== undefined ? { query: phase.query } : {}),
        };
        await ctx.db.patch(assistantId, {
          phases,
          updatedAt: Date.now(),
        });
        return;
      }
    }
  },
});

export const finalizeLastPendingFetch = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    sources: v.number(),
    items: v.optional(v.array(searchSourceValidator)),
  },
  handler: async (ctx, { assistantId, streamId, sources, items }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "fetch" && phase.pending) {
        phases[i] = {
          kind: "fetch",
          sources,
          ...(items !== undefined ? { items } : {}),
          ...(phase.contentOffset !== undefined
            ? { contentOffset: phase.contentOffset }
            : {}),
        };
        await ctx.db.patch(assistantId, {
          phases,
          updatedAt: Date.now(),
        });
        return;
      }
    }
  },
});

export const finalizeLastPendingWeather = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    place: v.optional(v.string()),
    approximate: v.optional(v.boolean()),
    latitude: v.optional(v.number()),
    longitude: v.optional(v.number()),
    timezone: v.optional(v.string()),
    tempUnit: v.optional(v.union(v.literal("C"), v.literal("F"))),
    windUnit: v.optional(v.union(v.literal("km/h"), v.literal("mph"))),
    temp: v.optional(v.number()),
    apparentTemp: v.optional(v.number()),
    humidity: v.optional(v.number()),
    windSpeed: v.optional(v.number()),
    code: v.optional(v.number()),
    isDay: v.optional(v.boolean()),
    precipitation: v.optional(v.number()),
    hourly: v.optional(v.array(weatherHourValidator)),
    daily: v.optional(v.array(weatherDayValidator)),
    error: v.optional(v.string()),
    // Used only when no pending phase exists to inherit a position from.
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, contentOffset, ...weather }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => {
      const phase: Record<string, unknown> = { kind: "weather" as const };
      for (const [key, value] of Object.entries(weather)) {
        if (value !== undefined) phase[key] = value;
      }
      if (offset !== undefined) phase.contentOffset = offset;
      return phase as typeof phases[number];
    };

    // Prefer the pending phase opened on tool-input-start; some providers
    // deliver the call in one shot with no pending phase, so append instead.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "weather" && phase.pending) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// The weather tool has no widget to show: the chat already has this place's, or
// there is no place to look up. Remove the pending weather phase opened on
// tool-input-start instead of finalizing it into a widget. No-op when no pending
// phase exists (one-shot providers that never opened one).
export const dropLastPendingWeather = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
  },
  handler: async (ctx, { assistantId, streamId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "weather" && phase.pending) {
        phases.splice(i, 1);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

// Fill the pending `chart` phase with the validated spec so the card can
// draw. Mirrors the weather finalizer: prefer the phase opened on
// tool-input-start, and append instead when a provider delivered the whole
// call in one shot and never opened one.
export const finalizeLastPendingChart = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    chart: chartSpecValidator,
    // Used only when no pending phase exists to inherit a position from.
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, chart, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "chart" && phase.pending) {
        phases[i] = {
          kind: "chart",
          chart,
          ...(phase.contentOffset !== undefined
            ? { contentOffset: phase.contentOffset }
            : {}),
        };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push({
      kind: "chart",
      chart,
      ...(contentOffset !== undefined ? { contentOffset } : {}),
    });
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// The tool rejected the model's spec, so the skeleton it opened on
// tool-input-start has nothing coming. Drop it now rather than leaving a card
// spinning for the rest of the turn (the turn-end sweep would get it, but
// that can be many seconds of a chart that never arrives).
export const dropLastPendingChart = internalMutation({
  args: { assistantId: v.id("messages"), streamId: attemptStreamId },
  handler: async (ctx, { assistantId, streamId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "chart" && phase.pending) {
        phases.splice(i, 1);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

export const finalizeLastPendingCalc = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    // Single calculations carry expression/result; batch calls carry `items`.
    expression: v.optional(v.string()),
    result: v.optional(v.string()),
    needsLatex: v.optional(v.boolean()),
    label: v.optional(v.string()),
    expressionTex: v.optional(v.string()),
    resultTex: v.optional(v.string()),
    error: v.optional(v.string()),
    items: v.optional(v.array(calcItemValidator)),
    // Where the call landed in the text, used only when no pending phase
    // exists to inherit a position from.
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, contentOffset, ...calc }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "calc" as const,
      ...(calc.expression !== undefined
        ? { expression: calc.expression }
        : {}),
      ...(calc.result !== undefined ? { result: calc.result } : {}),
      ...(calc.needsLatex !== undefined
        ? { needsLatex: calc.needsLatex }
        : {}),
      ...(calc.label !== undefined ? { label: calc.label } : {}),
      ...(calc.expressionTex !== undefined
        ? { expressionTex: calc.expressionTex }
        : {}),
      ...(calc.resultTex !== undefined ? { resultTex: calc.resultTex } : {}),
      ...(calc.error !== undefined ? { error: calc.error } : {}),
      ...(calc.items !== undefined ? { items: calc.items } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer to fill the pending phase opened when the model started writing
    // the call. Some providers deliver a tool call in one shot without a
    // tool-input-start, so there may be nothing pending — append a finalized
    // phase in that case so the result always surfaces.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "calc" && phase.pending) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

export const finalizeLastPendingThought = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    durationMs: v.number(),
    text: v.optional(v.string()),
  },
  handler: async (ctx, { assistantId, streamId, durationMs, text }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isCurrentAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const trimmed = text?.trim();
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "thought" && phase.pending) {
        phases[i] = {
          kind: "thought",
          durationMs,
          ...(phase.contentOffset !== undefined
            ? { contentOffset: phase.contentOffset }
            : {}),
          ...(trimmed ? { text: trimmed } : {}),
        };
        await ctx.db.patch(assistantId, {
          phases,
          updatedAt: Date.now(),
        });
        return;
      }
    }
  },
});

export const finalizeLastPendingMcp = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    server: v.optional(v.string()),
    tool: v.optional(v.string()),
    action: v.optional(v.string()),
    completed: v.optional(v.string()),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
    answeredError: v.optional(v.boolean()),
    ended: v.optional(stepEndValidator),
    reconnectServerId: v.optional(v.id("mcpServers")),
    contentOffset: v.optional(v.number()),
  },
  handler: async (
    ctx,
    {
      assistantId,
      streamId,
      server,
      tool,
      action,
      completed,
      ok,
      error,
      answeredError,
      ended,
      reconnectServerId,
      contentOffset,
    },
  ) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "mcp" as const,
      ...(server !== undefined ? { server } : {}),
      ...(tool !== undefined ? { tool } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(completed !== undefined ? { completed } : {}),
      ...(ok !== undefined ? { ok } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(answeredError !== undefined ? { answeredError } : {}),
      ...(ended !== undefined ? { ended } : {}),
      ...(reconnectServerId !== undefined ? { reconnectServerId } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase opened on tool-input-start; fall back to an
    // appended finalized phase when the provider delivered the call in one shot.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "mcp" && phase.pending) {
        phases[i] = {
          ...buildPhase(phase.contentOffset),
          ...(phase.approvalReceipt ? { approvalReceipt: true } : {}),
        };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

export const finalizeLastPendingSkill = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    name: v.optional(v.string()),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, name, ok, error, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "skill" as const,
      ...(name !== undefined ? { name } : {}),
      ...(ok !== undefined ? { ok } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase opened on tool-input-start; fall back to an
    // appended finalized phase when the provider delivered the call in one shot.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "skill" && phase.pending) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// A skill held back for safety (inference/ownSkillsHold.ts) didn't fail to load,
// so the chip opened for it goes away instead of saying it did.
export const dropLastPendingSkill = internalMutation({
  args: { assistantId: v.id("messages"), streamId: attemptStreamId },
  handler: async (ctx, { assistantId, streamId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const at = assistant.phases.findLastIndex((phase) => phase.kind === "skill" && phase.pending);
    if (at === -1) return;
    await ctx.db.patch(assistantId, { phases: assistant.phases.toSpliced(at, 1), updatedAt: Date.now() });
  },
});

// Settle a searchChatHistory call onto the message's pending `history` phase:
// just the query + how many past messages matched (the excerpts themselves
// only go to the model).
export const finalizeLastPendingHistory = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    query: v.optional(v.string()),
    matches: v.optional(v.number()),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, query, matches, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "history" as const,
      ...(query !== undefined ? { query } : {}),
      ...(matches !== undefined ? { matches } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase opened on tool-input-start; fall back to an
    // appended finalized phase when the provider delivered the call in one shot.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "history" && phase.pending) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// Settle a suggestIntegrations call onto the message's pending
// `integrationSuggestion` phase. Only listing ids + name snapshots are stored;
// the card hydrates live branding and install state from the store.
export const finalizeLastPendingIntegrationSuggestion = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    query: v.optional(v.string()),
    items: v.array(
      v.object({
        integrationId: v.id("integrations"),
        name: v.string(),
      }),
    ),
    // Used only when no pending phase exists to inherit a position from.
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, query, items, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "integrationSuggestion" as const,
      ...(query !== undefined ? { query } : {}),
      items,
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase opened on tool-input-start; fall back to an
    // appended finalized phase when the provider delivered the call in one shot.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "integrationSuggestion" && phase.pending) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// Settle an askUserQuestion call onto the message's pending `question` phase.
// An empty question list drops the phase instead — nothing renderable was
// asked, so no card and no composer morph.
export const finalizeLastPendingQuestion = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    questions: v.array(questionSpecValidator),
    // Used only when no pending phase exists to inherit a position from.
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, questions, contentOffset }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "question" as const,
      questions,
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase opened on tool-input-start; fall back to an
    // appended finalized phase when the provider delivered the call in one shot.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "question" && phase.pending) {
        if (questions.length === 0) {
          phases.splice(i, 1);
        } else {
          phases[i] = buildPhase(phase.contentOffset);
        }
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    if (questions.length === 0) return;
    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// A suggestIntegrations call that surfaced nothing installable renders no
// card — drop the pending phase instead of finalizing an empty one.
export const dropLastPendingIntegrationSuggestion = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
  },
  handler: async (ctx, { assistantId, streamId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "integrationSuggestion" && phase.pending) {
        phases.splice(i, 1);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

// Kicks off a background paint for a generateImage tool call: stamps the
// prompt and the call's number onto the pending `image` phase opened on
// tool-input-start (or opens one when the provider delivered the call in one
// shot), then schedules the worker — atomically, so a stamped phase always has
// a job in flight and clearPendingPhases can tell an orphaned phase (no prompt)
// from a live one. The worker gets the number and reads the prompt off the card.
// checkPaint goes with it: the worker is an action, and one that dies never
// settles its phase.
export const beginImageGeneration = internalMutation({
  args: {
    assistantId: v.id("messages"),
    threadId: v.id("threads"),
    userId: v.string(),
    prompt: v.string(),
    callIdx: v.number(),
    contentOffset: v.number(),
    // The stream this paint belongs to. A retry mints a fresh streamId, so the
    // worker can tell its reply is gone and quietly drop a stale paint instead
    // of splicing it into the new attempt.
    streamId: v.string(),
    // Idempotency key for the worker's usage deduction, minted from the stream
    // so a retried turn bills its own paint instead of colliding with the old one.
    billingKey: v.string(),
    skipBalanceCharge: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    {
      assistantId,
      threadId,
      userId,
      prompt,
      callIdx,
      contentOffset,
      streamId,
      billingKey,
      skipBalanceCharge,
    },
  ) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isOpenAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    // The first open card, so that pictures asked for together keep their order.
    const index = phases.findIndex((phase) => isWaitingCard(phase, {}));
    const card = phases[index];
    if (card?.kind === "image") {
      phases[index] = { ...card, prompt, callIdx };
    } else {
      phases.push({ kind: "image", prompt, callIdx, contentOffset, pending: true });
    }
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });

    const job = await ctx.scheduler.runAfter(0, internal.imageWorker.paintImage, {
      assistantId,
      threadId,
      userId,
      callIdx,
      streamId,
      billingKey,
      skipBalanceCharge,
    });
    await ctx.scheduler.runAfter(PAINT_CHECK_MS, internal.imageWorker.checkPaint, { job });
  },
});

// Settles the `image` phase once its background paint resolves: the worker
// hands back the stored pictures' URLs (or an error) and this fills the card
// that waits for it (isWaitingCard), or adds one when there is none. Tolerant
// of a vanished reply: the job can outlive a retry, in which case the message
// carries a fresh streamId (or is gone entirely) and the stale paint is
// dropped instead of spliced into the new attempt.
export const finalizeLastPendingImage = internalMutation({
  args: {
    assistantId: v.id("messages"),
    ...cardKeyArgs,
    count: v.optional(v.number()),
    images: v.optional(v.array(v.string())),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
    contentOffset: v.optional(v.number()),
    // When set, the paint only lands if the message still belongs to this
    // stream — a retry resets phases and mints a new streamId.
    expectedStreamId: v.optional(v.string()),
    // The stored files behind `images` and who they were recorded to. Marked
    // attached only when the paint actually lands below; a dropped paint
    // stays sweepable (uploads/ownership.ts).
    storageIds: v.optional(v.array(v.id("_storage"))),
    ownerUserId: v.optional(v.string()),
  },
  handler: async (
    ctx,
    {
      assistantId,
      callIdx,
      prompt,
      count,
      images,
      ok,
      error,
      contentOffset,
      expectedStreamId,
      storageIds,
      ownerUserId,
    },
  ) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      return;
    }
    if (expectedStreamId !== undefined && assistant.streamId !== expectedStreamId) {
      return;
    }
    // Locked while the image was painted: a locked chat keeps nothing readable.
    const thread = await ctx.db.get(assistant.threadId);
    if (thread?.lock) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (card: { prompt?: string; contentOffset?: number }) => ({
      kind: "image" as const,
      ...(card.prompt !== undefined ? { prompt: card.prompt } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(images !== undefined ? { images } : {}),
      ...(images !== undefined && ok && storageIds?.length ? { storageIds } : {}),
      ...(ok !== undefined ? { ok } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(card.contentOffset !== undefined ? { contentOffset: card.contentOffset } : {}),
    });

    // Kept, and recorded on this chat so a lock or purge elsewhere keeps
    // them while this phase shows them.
    const keepFiles = async () => {
      if (storageIds && ownerUserId) await markAttached(ctx, ownerUserId, storageIds);
      if (storageIds) await recordFileThreads(ctx, assistant.threadId, storageIds);
    };

    const index = phases.findIndex((phase) => isWaitingCard(phase, { callIdx, prompt }));
    const card = phases[index];
    if (card?.kind === "image") {
      phases[index] = buildPhase(card);
    } else {
      // Its card is gone: Stop took it off, or the reply ended without one.
      if (!isOpenAttempt(assistant, expectedStreamId)) return;
      phases.push(buildPhase({ prompt, contentOffset }));
    }
    await keepFiles();
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// The pending `mcp` chip opens on tool-input-start, before the call's input
// exists, so it starts anonymous. Once the input is parsed this stamps the
// integration + tool onto the still-pending phase, letting the client show
// the integration's branding and the developer's action phrase mid-run.
export const describeLastPendingMcp = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    server: v.string(),
    tool: v.optional(v.string()),
    action: v.optional(v.string()),
    completed: v.optional(v.string()),
  },
  handler: async (ctx, { assistantId, streamId, server, tool, action, completed }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant || !isOpenAttempt(assistant, streamId)) {
      return;
    }

    const phases = [...(assistant.phases ?? [])];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "mcp" && phase.pending && !phase.server) {
        phases[i] = {
          ...phase,
          server,
          ...(tool !== undefined ? { tool } : {}),
          ...(action !== undefined ? { action } : {}),
          ...(completed !== undefined ? { completed } : {}),
        };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

export const finalizeLastPendingDocument = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    op: v.union(v.literal("create"), v.literal("edit")),
    documentId: v.id("documents"),
    title: v.optional(v.string()),
    editCount: v.optional(v.number()),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, contentOffset, ...doc }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isCurrentAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "document" as const,
      op: doc.op,
      documentId: doc.documentId,
      ...(doc.title !== undefined ? { title: doc.title } : {}),
      ...(doc.editCount !== undefined ? { editCount: doc.editCount } : {}),
      ...(doc.ok !== undefined ? { ok: doc.ok } : {}),
      ...(doc.error !== undefined ? { error: doc.error } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    // Prefer the pending phase for this exact document. Older rows may have a
    // pending create phase without an id, so keep that fallback, but never add a
    // second finalized card for a document phase that's already present.
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "document" &&
        phase.pending &&
        phase.documentId === doc.documentId
      ) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "document" &&
        phase.pending &&
        phase.op === doc.op &&
        phase.documentId === undefined
      ) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "document" &&
        !phase.pending &&
        phase.documentId === doc.documentId &&
        phase.op === doc.op
      ) {
        phases[i] = buildPhase(phase.contentOffset ?? contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    // The reply ended before this card was ever on it: leave it off.
    if (!isOpenAttempt(assistant, streamId)) return;
    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// Remove the last pending `document` phase of a given op. Used when an edit
// lands nothing (every anchor missed): rather than finalizing a red "couldn't
// apply" card, we just drop the pending card so the failure never shows in the
// chat — the model still gets the misses back in the tool result to retry.
export const dropPendingDocumentPhase = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    op: v.union(v.literal("create"), v.literal("edit")),
  },
  handler: async (ctx, { assistantId, streamId, op }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "document" && phase.pending && phase.op === op) {
        phases.splice(i, 1);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

// Finalize an HTML artifact onto the message's pending `html` phase. Inline and
// full, create and edit all share this; matched by op (+ mode when both carry
// one) so a same-turn inline-create and full-create don't clobber each other,
// while an edit (whose pending phase has no mode yet) matches any op:"edit".
export const finalizeLastPendingHtml = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    op: v.union(v.literal("create"), v.literal("edit")),
    mode: v.union(v.literal("inline"), v.literal("full")),
    htmlId: v.id("htmlArtifacts"),
    title: v.optional(v.string()),
    editCount: v.optional(v.number()),
    ok: v.optional(v.boolean()),
    error: v.optional(v.string()),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, { assistantId, streamId, contentOffset, ...art }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant) {
      throw new Error("Assistant message not found");
    }
    if (!isCurrentAttempt(assistant, streamId)) return;

    const phases = [...(assistant.phases ?? [])];
    const buildPhase = (offset: number | undefined) => ({
      kind: "html" as const,
      mode: art.mode,
      op: art.op,
      htmlId: art.htmlId,
      ...(art.title !== undefined ? { title: art.title } : {}),
      ...(art.editCount !== undefined ? { editCount: art.editCount } : {}),
      ...(art.ok !== undefined ? { ok: art.ok } : {}),
      ...(art.error !== undefined ? { error: art.error } : {}),
      ...(offset !== undefined ? { contentOffset: offset } : {}),
    });

    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "html" &&
        phase.pending &&
        phase.op === art.op &&
        (phase.htmlId === undefined || phase.htmlId === art.htmlId) &&
        (phase.mode === undefined || phase.mode === art.mode)
      ) {
        phases[i] = buildPhase(phase.contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "html" &&
        !phase.pending &&
        phase.htmlId === art.htmlId &&
        phase.op === art.op &&
        (phase.mode === undefined || phase.mode === art.mode)
      ) {
        phases[i] = buildPhase(phase.contentOffset ?? contentOffset);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }

    // The reply ended before this card was ever on it: leave it off.
    if (!isOpenAttempt(assistant, streamId)) return;
    phases.push(buildPhase(contentOffset));
    await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
  },
});

// Attach the row id to the streaming `html` phase opened on tool-input-start.
// The pending phase is added the instant the tool starts (so the "Drawing a
// visualization" / "Building the page" card shows immediately), and the row id
// round-trips a beat later — this fills it in so the card can latch onto the
// live row and stream.
export const attachStreamingHtmlId = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    htmlId: v.id("htmlArtifacts"),
    mode: v.union(v.literal("inline"), v.literal("full")),
  },
  handler: async (ctx, { assistantId, streamId, htmlId, mode }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (
        phase.kind === "html" &&
        phase.pending &&
        phase.op === "create" &&
        phase.mode === mode &&
        !phase.htmlId
      ) {
        phases[i] = { ...phase, htmlId };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

/**
 * Move a streaming artifact from an inline card to the side panel mid-write.
 *
 * Only react artifacts need this: they declare `mode` inside the tool input,
 * so the row has to be opened before it's known. Patches the row and its
 * pending phase together, so the card and the panel never disagree about where
 * the thing is supposed to appear.
 */
export const promoteStreamingArtifactToFull = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    htmlId: v.id("htmlArtifacts"),
  },
  handler: async (ctx, { assistantId, streamId, htmlId }) => {
    const row = await ctx.db.get(htmlId);
    // Called off the model stream, outside any tool call: re-read the owner's
    // seat in this transaction, before either write.
    if (!row || !(await isStillAllowed(ctx, row.userId))) return;
    if (row.kind !== "full") {
      await ctx.db.patch(htmlId, { kind: "full" });
    }

    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;
    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "html" && phase.pending && phase.htmlId === htmlId) {
        if (phase.mode === "full") return;
        phases[i] = { ...phase, mode: "full" };
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

// Remove the last pending `html` phase of a given op. Used when an editHtml
// pass lands nothing (every anchor missed): drop the pending card so no failure
// shows in chat — the model still gets the misses back to retry.
export const dropPendingHtmlPhase = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    op: v.union(v.literal("create"), v.literal("edit")),
  },
  handler: async (ctx, { assistantId, streamId, op }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = [...assistant.phases];
    for (let i = phases.length - 1; i >= 0; i -= 1) {
      const phase = phases[i];
      if (phase.kind === "html" && phase.pending && phase.op === op) {
        phases.splice(i, 1);
        await ctx.db.patch(assistantId, { phases, updatedAt: Date.now() });
        return;
      }
    }
  },
});

// Remove the pending phase a tool call opened, when the call is refused: no
// answer will fill it. The model hears why and can call the tool again, which
// opens a new one. Cards of one kind look alike while they load, so the newest
// goes, unless they name their call.
export const dropPendingToolPhase = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    /** The phase as the call opened it. */
    opened: phaseValidator,
  },
  handler: async (ctx, { assistantId, streamId, opened }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    type ToolPhase = { kind: string; op?: string; toolCallId?: string; pending?: boolean };
    const { kind, op, toolCallId }: ToolPhase = opened;
    const index = assistant.phases.findLastIndex(
      (phase: ToolPhase) =>
        phase.pending && phase.kind === kind && phase.op === op && phase.toolCallId === toolCallId,
    );
    if (index < 0) return;
    await ctx.db.patch(assistantId, {
      phases: assistant.phases.toSpliced(index, 1),
      updatedAt: Date.now(),
    });
  },
});

// Drop any phases still marked pending — used when a generation is stopped or
// errors mid-thought/mid-search so the UI doesn't show a stuck indicator.
// Pending `image` phases WITH a prompt survive: the prompt is stamped in the
// same transaction that schedules the background paint, so those have a worker
// in flight that will land the picture (or an error) even after the turn ends.
// A pending image phase without a prompt never got its job scheduled — sweep it.
// (The filter itself lives in validators.ts so the stream watchdog shares it.)
export const clearPendingPhases = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
  },
  handler: async (ctx, { assistantId, streamId }) => {
    const assistant = await ctx.db.get(assistantId);
    if (!assistant?.phases || !isCurrentAttempt(assistant, streamId)) return;

    const phases = settledPhases(assistant.phases);
    if (!phases || phases === assistant.phases) return;

    await ctx.db.patch(assistantId, {
      phases,
      updatedAt: Date.now(),
    });
  },
});

// Liveness stamp for the watchdog (streamWatchdog.ts): the stream handler
// beats every ~25s while a turn is in flight. Quietly refuses to stamp a
// message that already settled, so a racing terminal write always wins.
export const recordAssistantHeartbeat = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
  },
  handler: async (ctx, { assistantId, streamId }) => {
    const message = await ctx.db.get(assistantId);
    if (!message || !isOpenAttempt(message, streamId)) return;
    await ctx.db.patch(assistantId, { heartbeatAt: Date.now() });
  },
});

export const streamAssistant = httpAction(handleStreamAssistant);

// What memory may keep of a reply once it has ended, or null for nothing: the
// reply was removed, failed or asked for again, or its chat was locked. Only a
// lock takes the stream off a reply, so one without it was locked since.
export const replyForMemory = internalQuery({
  args: { assistantId: v.id("messages"), streamId: v.string() },
  returns: v.union(
    v.null(),
    v.object({ stopped: v.boolean(), content: v.string() }),
  ),
  handler: async (ctx, { assistantId, streamId }) => {
    const reply = await ctx.db.get(assistantId);
    if (!reply || reply.streamId !== streamId || reply.status === "error") return null;
    const thread = await ctx.db.get(reply.threadId);
    if (!thread || thread.lock) return null;
    return { stopped: reply.status === "stopped", content: reply.content };
  },
});

/** Whether a chat can still be named here. A locked chat's name is sealed. */
export const canNameThread = internalQuery({
  args: { threadId: v.id("threads") },
  returns: v.boolean(),
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    return thread !== null && !thread.lock;
  },
});

/* A locked chat's name is sealed, and its row keeps the placeholder. A chat its
   owner has named since the title was asked for is "ready", and keeps that name. */
const awaitsTitle = (thread: Doc<"threads">) =>
  !thread.lock && thread.titleStatus !== "ready";

export const setThreadTitle = internalMutation({
  args: {
    threadId: v.id("threads"),
    title: v.string(),
  },
  handler: async (ctx, { threadId, title }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || !awaitsTitle(thread)) return;
    await ctx.db.patch(threadId, {
      title,
      titleStatus: "ready",
      updatedAt: Date.now(),
    });
  },
});

// Regeneration's landing pad. The title is optional on purpose: when the model
// couldn't be reached the thread keeps the name it had, and `updatedAt` stays
// put either way so a re-title never shuffles the sidebar under the cursor.
export const finishTitleRegeneration = internalMutation({
  args: {
    threadId: v.id("threads"),
    title: v.optional(v.string()),
  },
  handler: async (ctx, { threadId, title }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || !awaitsTitle(thread)) return;
    await ctx.db.patch(threadId, {
      ...(title ? { title } : {}),
      titleStatus: "ready",
    });
  },
});

/** Whose chat this is. Scheduled actions run without an auth identity. */
export const threadOwner = internalQuery({
  args: { threadId: v.id("threads") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { threadId }) => (await ctx.db.get(threadId))?.userId ?? null,
});

// These four moved to replyJobs.ts, which checks what they are given. A reply
// that is running while a deploy lands still asks for the next job by its old
// name, so the names stay for now.
export const runAssistantTurn = internalAction({
  args: v.any(),
  handler: async (ctx, args): Promise<void> => {
    await ctx.runAction(internal.replyJobs.runAssistantTurn, args);
  },
});

export const finalizeAssistantTurn = internalAction({
  args: v.any(),
  handler: async (ctx, args): Promise<void> => {
    await ctx.runAction(internal.replyJobs.finalizeAssistantTurn, args);
  },
});

export const generateThreadTitle = internalAction({
  args: v.any(),
  handler: async (ctx, args): Promise<void> => {
    await ctx.runAction(internal.replyJobs.generateThreadTitle, args);
  },
});

export const regenerateThreadTitle = internalAction({
  args: v.any(),
  handler: async (ctx, args): Promise<void> => {
    await ctx.runAction(internal.replyJobs.regenerateThreadTitle, args);
  },
});

export const streamAssistantOptions = publicHttpAction(async () => {
  return streamAssistantOptionsResponse();
});
