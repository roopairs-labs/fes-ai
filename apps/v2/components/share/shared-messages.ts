import type { ChatMessage, MessagePhase } from "@/lib/messages";
import type { SharedThreadPayload } from "@/lib/thread-transcript";

/** A shared chat's messages, as the thread view draws them. Each card goes back
 *  to where it was in its reply. */
export function sharedMessages(thread: SharedThreadPayload): ChatMessage[] {
  return thread.messages.map((message) => {
    const phases: MessagePhase[] = message.artifacts.map((artifact) => {
      const card = {
        op: artifact.op,
        editCount: artifact.editCount ?? undefined,
        contentOffset: artifact.contentOffset ?? undefined,
        ok: true,
      };
      return artifact.kind === "document"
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
    });
    for (const { chart, contentOffset } of message.charts ?? []) {
      phases.push({ kind: "chart", chart, contentOffset: contentOffset ?? undefined });
    }
    for (const { name, contentOffset } of message.leftOut ?? []) {
      phases.push({ kind: "leftOut", name, contentOffset: contentOffset ?? undefined });
    }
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
