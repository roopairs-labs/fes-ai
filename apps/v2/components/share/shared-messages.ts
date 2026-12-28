import type { ChatMessage, MessagePhase } from "@/lib/messages";
import { inReplyOrder, type SharedThreadPayload } from "@/lib/thread-transcript";

/** A shared chat's messages, as the thread view draws them. Each card goes back
 *  to where it was in its reply. */
export function sharedMessages(thread: SharedThreadPayload): ChatMessage[] {
  return thread.messages.map((message) => {
    const cards: { index?: number; phase: MessagePhase }[] = message.artifacts.map((artifact) => {
      const card = {
        op: artifact.op,
        editCount: artifact.editCount ?? undefined,
        contentOffset: artifact.contentOffset ?? undefined,
        ok: true,
      };
      const phase: MessagePhase = artifact.kind === "document"
        ? {
            ...card,
            kind: "document",
            documentId: artifact.refId,
            title: thread.documents[artifact.refId]?.title,
          }
        : {
            ...card,
            kind: "html",
            htmlId: artifact.refId,
            title: thread.visualizations[artifact.refId]?.title,
            mode: thread.visualizations[artifact.refId]?.kind,
          };
      return { index: artifact.index, phase };
    });
    for (const { chart, contentOffset, index } of message.charts ?? []) {
      cards.push({ index, phase: { kind: "chart", chart, contentOffset: contentOffset ?? undefined } });
    }
    for (const { name, contentOffset, index } of message.leftOut ?? []) {
      cards.push({ index, phase: { kind: "leftOut", name, contentOffset: contentOffset ?? undefined } });
    }
    const phases = inReplyOrder(cards).map(({ phase }) => phase);
    /* Whirl-painted pictures ride the payload as plain URLs — an image
       phase puts them through the same MorphingImage cards as a live
       thread. (?? guards a payload from a backend that predates the
       field.) */
    const images = message.images ?? [];
    if (images.length > 0) {
      phases.push({ kind: "image", images, ok: true });
    }
    return {
      id: message.id,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
      attachments: message.attachments,
      ...(message.role === "assistant" ? { status: "complete" as const } : {}),
      ...(phases.length > 0 ? { phases } : {}),
    };
  });
}
